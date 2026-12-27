// Only metadata is loaded when opening a version. A file is read only after
// explicit confirmation, or when the owner asks to compare/download a copy.
const DELIVERY_COPY_BYTES = 16 * 1024 * 1024;
const DELIVERY_TEXT_BYTES = 512 * 1024;

function deliveryBytes(size) {
  const units = ["B", "KiB", "MiB", "GiB"];
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index++; }
  return size.toLocaleString(displayLocale(), { maximumFractionDigits: 2 }) + " " + units[index];
}

function deliveryBase64(bytes) {
  const parts = [];
  for (let start = 0; start < bytes.length; start += 24576) {
    // Each block is a multiple of three, so only the last can need padding.
    parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))));
  }
  return parts.join("");
}

async function deliveryHash(bytes) {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function deliveryCopyBytes(file, result) {
  const value = result.base64;
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > DELIVERY_COPY_BYTES ||
      typeof value !== "string" || value.length !== Math.ceil(file.size / 3) * 4) throw new Error();
  const binary = atob(value);
  if (binary.length !== file.size) throw new Error();
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (await deliveryHash(bytes) !== file.sha256) throw new Error();
  return bytes;
}

// Limit the matrix *after* removing matching edges. A tiny change in a
// large file still gets an exact shortest edit script with two context lines.
function deliveryLineDelta(oldText, newText) {
  const split = text => text ? text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n") : [];
  const a = split(oldText), b = split(newText);
  if (a.length + b.length > 40000) return null;
  let start = 0, m = a.length, n = b.length;
  while (start < m && start < n && a[start] === b[start]) start++;
  while (m > start && n > start && a[m - 1] === b[n - 1]) { m--; n--; }
  const width = n - start + 1;
  const cells = (m - start + 1) * width;
  if (cells > 2000000) return null;
  const scores = new Uint16Array(cells);
  const index = (i, j) => (i - start) * width + j - start;
  for (let i = m - 1; i >= start; i--) {
    for (let j = n - 1; j >= start; j--) {
      const k = index(i, j);
      scores[k] = a[i] === b[j] ? scores[k + width + 1] + 1 : Math.max(scores[k + 1], scores[k + width]);
    }
  }
  const lines = [], context = 2;
  let i = start, j = start, removed = 0, added = 0;
  for (let k = Math.max(0, start - context); k < start; k++) {
    lines.push({ kind: "same", old: k + 1, next: k + 1, text: a[k] });
  }
  while (i < m || j < n) {
    const k = index(i, j);
    if (i < m && j < n && a[i] === b[j]) {
      lines.push({ kind: "same", old: i + 1, next: j + 1, text: a[i] });
      i++; j++;
    } else if (i < m && (j === n || scores[k + width] >= scores[k + 1])) {
      lines.push({ kind: "remove", old: i + 1, text: a[i] });
      i++; removed++;
    } else {
      lines.push({ kind: "add", next: j + 1, text: b[j] });
      j++; added++;
    }
  }
  for (let k = 0; k < Math.min(context, a.length - m); k++) {
    lines.push({ kind: "same", old: m + k + 1, next: n + k + 1, text: a[m + k] });
  }
  const visible = [];
  let through = -1, partial = false;
  for (let k = 0; k < lines.length; k++) {
    if (lines[k].kind === "same") continue;
    const from = Math.max(0, k - context, through + 1);
    if (through >= 0 && from > through + 1) visible.push({ kind: "gap" });
    for (let p = from; p <= Math.min(lines.length - 1, k + context); p++) {
      through = p;
      if (visible.length >= 240) { partial = true; break; }
      const line = lines[p];
      if (line.text.length > 600) {
        partial = true;
        visible.push({ ...line, text: line.text.slice(0, 600) + "…" });
      } else visible.push(line);
    }
    if (visible.length >= 240 && through < lines.length - 1) { partial = true; break; }
  }
  return { added, removed, lines: visible, partial };
}

function deliveryTextResult(a, b) {
  if (a.length > DELIVERY_TEXT_BYTES || b.length > DELIVERY_TEXT_BYTES) return { type: "large" };
  const decode = data => new TextDecoder("utf-8", { fatal: true }).decode(data);
  try {
    const left = decode(a), right = decode(b);
    const binary = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
    if (binary.test(left) || binary.test(right)) return { type: "binary" };
    const delta = deliveryLineDelta(left, right);
    return delta ? { type: "text", ...delta } : { type: "large" };
  } catch {
    return { type: "binary" };
  }
}

// Allow only bounded PNG and JPEG rasters, detected by signature and
// dimensions. Never trust a supplied filename, execute markup or decode SVG.
function deliveryRasterMime(data) {
  const safe = (w, h) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 12000000;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 33 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 &&
      safe(view.getUint32(16), view.getUint32(20))) return "image/png";
  if (data.length < 12 || view.getUint16(0) !== 0xffd8) return "";
  let pos = 2;
  while (pos + 9 < data.length && data[pos] === 255) {
    const marker = data[pos + 1], length = view.getUint16(pos + 2);
    if (length < 2 || pos + length + 2 > data.length || marker === 0xda) return "";
    if (marker === 0xc0 || marker === 0xc2) {
      return length >= 8 && safe(view.getUint16(pos + 7), view.getUint16(pos + 5)) ? "image/jpeg" : "";
    }
    pos += length + 2;
  }
  return "";
}

function deliveryArchiveRequest(row, action, params, signal) {
  const { task, seriesKey } = row;
  return apiRequest("/delivery-files", { method: "POST", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, id: task.id, expectedCreatedAt: task.createdAt,
      expectedUpdatedAt: task.updatedAt, key: seriesKey, ...params }),
  });
}

async function deliveryReadArchive(row, file, signal) {
  const { archiveId, versionId } = file;
  const result = await deliveryArchiveRequest(row, "read", { archiveId, versionId }, signal);
  const bytes = await deliveryCopyBytes(file, result);
  signal.throwIfAborted();
  return bytes;
}

async function downloadArchive(file, base64, signal) {
  const bytes = await deliveryCopyBytes(file, { base64 });
  signal?.throwIfAborted();
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name.replace(/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_");
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

function useDeliveryArchive(row, enabled) {
  const [meta, setMeta] = React.useState(null);
  const [pending, setPending] = React.useState(null);
  const [operation, setOperation] = React.useState("");
  const [feedback, setFeedback] = React.useState("");
  const active = React.useRef(null);
  const request = async (action, run) => {
    if (!enabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setFeedback("");
    setOperation(action);
    try {
      const result = await inboxRequest(run, controller.signal, action === "list" ? 15000 : 90000);
      if (controller.signal.aborted) return;
      if (action === "download") {
        setFeedback(t("已请求下载，请确认文件已保存。"));
        return;
      }
      if (!Array.isArray(result?.files) || !Number.isSafeInteger(result.maxFileBytes)) throw new Error();
      setMeta(result);
      setPending(null);
      if (action !== "list") setFeedback(action === "attach" ? t("已保存副本") : t("已移除副本，保留版本记录。"));
    } catch (error) {
      if (controller.signal.aborted) return;
      const write = action === "attach" || action === "remove";
      setPending(null);
      if (action !== "download" || error?.status === 409) setMeta(null);
      setFeedback(write && !error?.status ? t("无法确认保存结果，请刷新副本列表后核对。") :
        error?.status && error.status !== 404 ? error.message :
          action === "list" ? t("副本列表暂不可用。") : t("副本不可用或校验失败。"));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setOperation("");
      }
    }
  };
  const load = () => request("list", signal => deliveryArchiveRequest(row, "list", {}, signal));
  React.useEffect(() => {
    setMeta(null);
    setOperation("");
    setPending(null);
    setFeedback("");
    if (enabled) void load();
    return () => { active.current?.abort(); active.current = null; };
  }, [row, enabled]);
  const choose = (version, file) => {
    if (!file || !enabled || active.current || !meta || row.task.archived) return;
    const limit = Math.min(meta.maxFileBytes, DELIVERY_COPY_BYTES);
    if (file.size > limit) {
      setFeedback(t("文件过大，单个副本最多 {0}。", [deliveryBytes(limit)]));
      return;
    }
    if (meta.usedBytes + file.size > meta.limitBytes) {
      setFeedback(t("剩余空间不足，请在「维护与备份」管理副本。"));
      return;
    }
    setPending({ action: "attach", version, file });
    setFeedback("");
  };
  const remove = (version, file) => {
    if (!enabled || active.current) return;
    setPending({ action: "remove", version, file });
    setFeedback("");
  };
  const confirm = () => {
    if (!pending || !enabled || active.current) return;
    const { action, version, file } = pending;
    if (action === "attach" && row.task.archived) return;
    return request(action, async signal => {
      const versionId = version.id;
      if (action === "remove") {
        return deliveryArchiveRequest(row, action, { versionId, archiveId: file.archiveId }, signal);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = await deliveryHash(bytes);
      signal.throwIfAborted();
      const result = await deliveryArchiveRequest(row, action, { versionId, name: file.name, base64: deliveryBase64(bytes) }, signal);
      const saved = result.files?.find(item => item.versionId === versionId);
      if (saved?.sha256 !== digest || saved.size !== bytes.length) throw new Error();
      return result;
    });
  };
  const download = file => request("download", async signal => {
    const { archiveId, versionId } = file;
    const result = await deliveryArchiveRequest(row, "read", { archiveId, versionId }, signal);
    await downloadArchive(file, result.base64, signal);
  });
  return { meta, pending, operation, feedback, choose, remove, confirm, download, load,
    busy: !!operation && operation !== "list", cancel: () => setPending(null) };
}

function DeliveryArchiveEntry({ version, number, archive, archived }) {
  const input = React.useRef(null);
  const file = archive.meta?.files.find(item => item.versionId === version.id);
  if (!archive.meta) return null;
  if (!file) return h("section", { className: "sk-archive-entry" },
    h("span", { className: "sub" }, t("未保存副本")),
    !archived && h(React.Fragment, null,
      h("input", { type: "file", ref: input, hidden: true, disabled: archive.busy,
        "aria-label": t("选择 v{0} 的文件", [number]), onChange: event => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          archive.choose(version, picked);
        } }),
      h("button", { type: "button", className: "sk-text sk-archive-attach", disabled: archive.busy,
        onClick: () => input.current?.click() }, t("保存副本"))));
  const addedLater = version.reviewedAt && Date.parse(file.at) >= Date.parse(version.reviewedAt);
  return h("section", { className: "sk-archive-entry" },
    h("strong", null, file.name),
    h("span", { className: "sub" }, t("已保存副本"), " · ", deliveryBytes(file.size), " · ", new Date(file.at).toLocaleString(displayLocale())),
    h("details", null, h("summary", null, t("核对 SHA-256")), h("code", null, file.sha256)),
    addedLater && h("p", { className: "sub" }, t("此副本在验收后添加，原验收意见不证明这份文件已通过。")),
    h("button", { type: "button", className: "sk-text sk-archive-download", disabled: archive.busy,
      onClick: () => archive.download(file) }, t("下载副本")),
    h("button", { type: "button", className: "sk-text sk-archive-remove", disabled: archive.busy,
      onClick: () => archive.remove(version, file) }, t("移除副本")));
}

function DeliveryArchiveConfirm({ archive, versions }) {
  const { action, version, file } = archive.pending;
  return h("div", { className: "sk-archive-confirm" },
    h("strong", null, "v" + (versions.indexOf(version) + 1) + " · " + file.name),
    h("p", null, deliveryBytes(file.size), " · ", version.note),
    action === "remove" ?
      h("p", { role: "alert" }, t("仅删除看板保存的这份副本，无法撤销。原文件、版本记录和验收意见保留。")) :
      h(React.Fragment, null,
        h("p", null, t("将文件复制到运行看板的设备。若连接远程 DSH，文件会上传到该主机。看板 JSON 备份不含副本。")),
        version.reviewedAt && h("p", { role: "alert" }, t("已有验收意见，保存副本不会自动验收所选文件。"))));
}

function DeliveryDiffView({ result }) {
  if (result.type === "binary") return h("p", { className: "sub" }, t("文件不是可逐行比较的 UTF-8 文本。"));
  if (result.type === "large") return h("p", { className: "sub" }, t("文本超过 512 KiB 或变更范围过大，请下载两份副本核对。"));
  if (result.type === "error") return h("p", { role: "alert" }, t("未能核对两份副本，请刷新列表后重试。"));
  if (result.type === "raster") return h(DeliveryRasterPair, { images: result.images });
  if (!result.added && !result.removed) return h("p", { className: "sub" }, t("文本各行一致，文件编码标记或换行方式不同。"));
  return h("section", { className: "sk-version-diff" },
    h("strong", null, t("新增 {0} 行 · 删除 {1} 行", [result.added, result.removed])),
    result.partial && h("p", { className: "sub" }, t("仅展示部分行或长行的开头，计数包含全部变化。")),
    h("div", { className: "sk-line-changes" }, result.lines.map((line, index) =>
      line.kind === "gap" ? h("div", { key: index }, "…") :
        h("div", { key: index, "data-change": line.kind },
          h("span", null, line.old), h("span", null, line.next),
          h("b", null, line.kind === "add" ? "+" : line.kind === "remove" ? "−" : ""),
          h("code", null, line.text)))));
}

function DeliveryRasterPair({ images }) {
  const [urls, setUrls] = React.useState([]);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    const next = images.map(image => URL.createObjectURL(new Blob([image.data], { type: image.mime })));
    setUrls(next);
    return () => { for (const url of next) URL.revokeObjectURL(url); };
  }, [images]);
  return failed ? h("p", { className: "sub" }, t("无法在此处预览图片。")) :
    h("div", { className: "sk-version-images" }, urls.map((url, index) =>
      h("figure", { key: url }, h("img", { src: url, alt: images[index].name, onError: () => setFailed(true) }),
        h("figcaption", null, images[index].name))));
}

function DeliveryComparison({ row, archive }) {
  const { versions } = row;
  const [indexes, setIndexes] = React.useState([versions.length - 2, versions.length - 1]);
  const [result, setResult] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const active = React.useRef(null);
  const cancel = () => { active.current?.abort(); active.current = null; };
  React.useEffect(() => () => cancel(), []);
  const files = indexes.map(index => archive.meta?.files.find(file => file.versionId === versions[index].id));
  const ready = files.every(Boolean);
  const same = ready && files[0].sha256 === files[1].sha256;
  const delta = ready ? files[1].size - files[0].size : 0;
  const select = (side, value) => {
    cancel();
    setResult(null);
    setBusy(false);
    const next = indexes.slice();
    next[side] = Number(value);
    if (next[0] === next[1]) next[1 - side] = indexes[side];
    setIndexes(next);
  };
  const compare = async () => {
    if (!ready || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setResult(null);
    try {
      const data = await inboxRequest(async signal => {
        const pair = [];
        for (const file of files) pair.push(await deliveryReadArchive(row, file, signal));
        return pair;
      }, controller.signal, 90000);
      if (controller.signal.aborted) return;
      const images = data.map((bytes, i) => ({ data: bytes, name: "v" + (indexes[i] + 1) + " · " + files[i].name,
        mime: deliveryRasterMime(bytes) }));
      setResult(images.every(image => image.mime) ? { type: "raster", images } : deliveryTextResult(...data));
    } catch {
      if (!controller.signal.aborted) setResult({ type: "error" });
    } finally {
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  };
  return h("section", { className: "sk-version-compare" },
    h("div", { className: "sk-comparison-pair" }, indexes.map((index, side) => {
      const version = versions[index], file = files[side];
      return h("section", { key: side },
        h("label", null, side ? t("对比版本") : t("基准版本"),
          h("select", { className: "sk-select", value: index, onChange: event => select(side, event.target.value) },
            versions.map((item, i) => h("option", { value: i, key: item.id }, "v" + (i + 1))))),
        h("time", { dateTime: version.at }, new Date(version.at).toLocaleString(displayLocale())),
        h("p", null, version.note),
        h("strong", null, version.decision === "accepted" ? t("已通过") : version.decision === "revise" ?
          t("需修改") : index === versions.length - 1 ? t("待核对") : t("已被替代")),
        version.reviewNote && h("p", null, version.reviewNote),
        file && h("p", { className: "sub" }, file.name, " · ", deliveryBytes(file.size)),
        file && version.reviewedAt && Date.parse(file.at) >= Date.parse(version.reviewedAt) &&
          h("p", { className: "sub" }, t("此副本在验收后添加，原验收意见不证明这份文件已通过。")));
    })),
    !ready ? h("p", { className: "sub" }, t("可先对照版本说明与验收意见。两版都保存副本后可比较文件。")) :
      h(React.Fragment, null,
        h("strong", { className: "sk-comparison-status" }, same ? t("两份副本的 SHA-256 一致") :
          t("内容不同 · 大小变化 {0} 字节", [(delta > 0 ? "+" : "") + delta.toLocaleString(displayLocale())])),
        !same && !result && h("button", { type: "button", className: "sk-btn sk-compare-files", onClick: compare, disabled: busy },
          busy ? t("正在比较…") : t("比较文件内容")),
        result && h(DeliveryDiffView, { result })));
}
