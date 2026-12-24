// Composition-root inputs for the Gateway: one config + one paths value,
// computed once per process. Engine and job code receive this object instead
// of reading module-level CFG/PATHS singletons.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/load.js';
import { resolvePkgRoot, resolvePyRoot } from './config/defaults.js';
import { isWsl } from './config/platform.js';
import { getHome } from './home.js';
import { createPaths } from './paths/create.js';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export function createRuntimeEnv() {
    const pkgRoot = resolvePkgRoot(HERE);
    const pyRoot = resolvePyRoot(pkgRoot);
    const home = getHome();
    const env = process.env;
    const loaded = loadConfig({
        env,
        home,
        pkgRoot,
        readFile: (p) => fs.readFileSync(p, 'utf8'),
    });
    const paths = createPaths({
        pkgRoot,
        pyRoot,
        config: loaded.config,
        env,
        isWsl: isWsl(),
        distro: env.WSL_DISTRO_NAME || 'Ubuntu',
        hasWindowsMount: fs.existsSync('/mnt/c'),
        exists: fs.existsSync,
    });
    return { config: loaded.config, paths };
}
//# sourceMappingURL=app-context.js.map