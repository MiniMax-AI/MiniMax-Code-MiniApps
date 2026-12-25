import { useEffect, useState } from 'react';

export function FileModal({ mode, workspace, onClose, onOpen }: any) {
  const [files, setFiles] = useState<any[]>([]);
  const [root, setRoot] = useState('');
  const [filter, setFilter] = useState('');
  const [browse, setBrowse] = useState(false);
  const [data, setData] = useState<any>({ dir: '', parent: null, dirs: [], files: [] });
  const [name, setName] = useState('draft.md');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!workspace) {
      setBrowse(true);
      return;
    }
    setBrowse(false);
    setError('');
    fetch('/api/fs/workspace?dir=' + encodeURIComponent(workspace))
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error('LIST_FAILED'))))
      .then((result) => {
        setRoot(result.root ?? workspace);
        setFiles(result.files ?? []);
      })
      .catch(() => {
        setError('无法读取工作区，改为手动浏览');
        setBrowse(true);
      });
  }, [workspace]);

  const loadDir = async (target: string) => {
    const response = await fetch('/api/fs/list?dir=' + encodeURIComponent(target));
    if (!response.ok) {
      setError('无法读取该目录');
      return;
    }
    setError('');
    setData(await response.json());
  };

  useEffect(() => {
    if (browse) void loadDir('');
  }, [browse]);

  const join = (dir: string, file: string) => dir.replace(/[\\/]+$/, '') + '/' + file;
  const targetPath = workspace ? join(workspace, name) : data.dir ? join(data.dir, name) : name;
  const shown = files.filter((file) => file.rel.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header>
          <strong>{mode === 'new' ? '新建文稿' : '打开文稿'}</strong>
          <button onClick={onClose}>关闭</button>
        </header>
        {!browse ? (
          <>
            <div className="path">工作区：{root || workspace}</div>
            <div className="filter">
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="筛选 .md 文件" />
            </div>
            <div className="list">
              {shown.length === 0 ? <div className="empty-row">这个工作区里没有 .md 文件</div> : null}
              {shown.map((file) => (
                <button key={file.path} className="row" onClick={() => onOpen(file.path, false)}>{file.rel}</button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="path">{data.dir || '选择一个磁盘或目录'}{error ? ' · ' + error : ''}</div>
            <div className="list">
              {data.parent ? <button className="row" onClick={() => void loadDir(data.parent)}>.. 上一级</button> : null}
              {(data.dirs ?? []).map((entry: any) => (
                <button key={entry.path} className="row" onClick={() => void loadDir(entry.path)}>{'\u{1F4C1} ' + entry.name}</button>
              ))}
              {mode === 'open'
                ? (data.files ?? []).map((entry: any) => (
                    <button key={entry.path} className="row" onClick={() => onOpen(entry.path, false)}>{'\u{1F4C4} ' + entry.name}</button>
                  ))
                : null}
            </div>
          </>
        )}
        <div className="switch">
          {workspace && !browse ? <button onClick={() => setBrowse(true)}>浏览其他目录</button> : null}
          {workspace && browse ? <button onClick={() => setBrowse(false)}>返回工作区</button> : null}
        </div>
        {mode === 'new' ? (
          <footer>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="文件名.md" />
            <button onClick={() => onOpen(targetPath, true)} disabled={!workspace && !data.dir}>创建</button>
          </footer>
        ) : null}
      </div>
    </div>
  );
}
