// HTTP 请求统计；端口由组合根解析（resolveHttpConfig），模块加载不读配置。
import { parsePortArg } from '#shared/platform/ports.js';
export function resolveHttpConfig(input) {
    return {
        PORT: parsePortArg([...input.argv]) ?? Number(input.env.VIEWPORT_PORT || input.httpPort),
        HOST: '127.0.0.1',
    };
}
//# sourceMappingURL=config.js.map