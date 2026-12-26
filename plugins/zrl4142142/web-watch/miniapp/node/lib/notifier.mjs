// 推送：页面实时事件（SSE）+ 外部 webhook（企业微信 / 飞书 / 钉钉群机器人）。
// 凭据由用户在页面里填，落在 dataDir，不进插件包。

export class Notifier {
  constructor({ logger } = {}) {
    this.clients = new Set();
    this.logger = logger;
  }

  addClient(res, id) {
    const client = { res, id };
    this.clients.add(client);
    return () => this.clients.delete(client);
  }

  broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      try {
        client.res.write(payload);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  clientCount() {
    return this.clients.size;
  }

  /** 结束所有 SSE 连接，供 dispose 收尾时调用。 */
  closeAll() {
    for (const client of this.clients) {
      try {
        client.res.end();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
  }

  /** 按 webhook 域名猜协议；猜不到就用通用 text 格式。 */
  async pushWebhook(url, title, content) {
    if (!url) return { sent: false, reason: 'no_webhook' };
    let body;
    const host = safeHost(url);
    if (host.includes('open.feishu.cn')) {
      body = { msg_type: 'text', content: { text: `${title}\n${content}` } };
    } else if (host.includes('qyapi.weixin.qq.com')) {
      body = { msgtype: 'text', text: { content: `${title}\n${content}` } };
    } else if (host.includes('oapi.dingtalk.com')) {
      body = { msgtype: 'text', text: { content: `${title}\n${content}` } };
    } else {
      body = { title, content, text: `${title}\n${content}` };
    }
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return { sent: response.ok, status: response.status };
    } catch (error) {
      this.logger?.warn?.('web-watch.webhook.failed', { error: String(error?.message ?? error) });
      return { sent: false, reason: String(error?.message ?? error) };
    }
  }
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
