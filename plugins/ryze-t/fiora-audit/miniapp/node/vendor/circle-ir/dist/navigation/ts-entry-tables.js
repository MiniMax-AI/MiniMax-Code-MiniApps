/**
 * Entry-point recognition data for TypeScript/JavaScript (`entry-index@0.1`).
 *
 * Framework knowledge lives here as tables, not as branches in the
 * extractor: adding a framework is a row plus fixtures. A consumer may pass
 * its own tables to `buildTsCallGraph` in place of these defaults.
 */
/**
 * Platform suffixes React Native resolves (`Button.ios.tsx`, `index.android.js`):
 * the core platforms, `native` and `web`, and `windows` / `macos` for
 * react-native-windows and react-native-macos. One list for the platform-file
 * and entry rows below.
 */
export const RN_PLATFORM_SUFFIXES = ['ios', 'android', 'native', 'web', 'windows', 'macos'];
const RN_PLATFORM = `(?:\\.(?:${RN_PLATFORM_SUFFIXES.join('|')}))?`;
export const DEFAULT_ENTRY_TABLES = {
    routes: {
        packages: ['express', 'fastify', 'koa-router', '@koa/router', 'hono', 'restify', 'polka', 'router'],
        verbs: ['get', 'post', 'put', 'delete', 'del', 'patch', 'options', 'head', 'all'],
        mountVerbs: ['use'],
        routeChain: 'route',
    },
    decorators: [
        { package: '@nestjs/common', names: ['Get', 'Post', 'Put', 'Delete', 'Patch', 'Options', 'Head', 'All'], kind: 'route', on: 'method', prefixFrom: 'Controller' },
        { package: '@nestjs/microservices', names: ['MessagePattern', 'EventPattern'], kind: 'listener', on: 'method' },
        { package: '@nestjs/websockets', names: ['SubscribeMessage'], kind: 'listener', on: 'method' },
        { package: '@nestjs/schedule', names: ['Cron', 'Interval', 'Timeout'], kind: 'scheduled', on: 'method' },
        { package: '@nestjs/common', names: ['Injectable', 'Controller'], kind: 'bean', on: 'class' },
    ],
    tests: {
        functions: ['describe', 'it', 'test', 'suite', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'before', 'after'],
        filePattern: /(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|(?:(?:^|\/)__tests__\/)/,
    },
    reactRouter: {
        packages: ['react-router', 'react-router-dom'],
        routeElements: ['Route'],
        routerFactories: ['createBrowserRouter', 'createHashRouter', 'createMemoryRouter', 'createStaticRouter', 'useRoutes'],
    },
    nextFileRoutes: { dependency: 'next' },
    scripts: {
        dirs: ['scripts', 'bin'],
        shebang: true,
    },
    toolFiles: [
        { dependencies: ['react-native', 'expo'], pattern: new RegExp(`^index${RN_PLATFORM}\\.[cm]?[jt]sx?$`), kind: 'main', tool: 'react-native' },
        { dependencies: ['expo'], pattern: new RegExp(`^App${RN_PLATFORM}\\.[jt]sx?$`), kind: 'main', tool: 'expo' },
        { dependencies: ['react-native', 'expo'], pattern: /^metro\.config\.[cm]?[jt]s$/, kind: 'main', tool: 'metro' },
        { dependencies: ['react-native', 'expo', 'jest'], pattern: /^babel\.config\.[cm]?[jt]s$/, kind: 'main', tool: 'babel' },
        { dependencies: ['expo'], pattern: /^app\.config\.[cm]?[jt]s$/, kind: 'main', tool: 'expo' },
        { dependencies: ['jest'], pattern: /^jest\.config\.[cm]?[jt]s$/, kind: 'main', tool: 'jest' },
        { dependencies: ['jest'], pattern: /(?:^|\/)jest[.-]?setup[\w.-]*\.[cm]?[jt]sx?$/i, kind: 'test', tool: 'jest' },
        { dependencies: ['jest'], pattern: /(?:^|\/)__mocks__\/.+\.[cm]?[jt]sx?$/, kind: 'test', tool: 'jest' },
        { dependencies: ['jest'], pattern: /(?:(?:^|\/)__tests__\/.+|\.(?:test|spec))\.[cm]?[jt]sx?$/, kind: 'test', tool: 'jest' },
        { dependencies: ['vitest'], pattern: /^vitest\.(?:config|workspace)\.[cm]?[jt]s$/, kind: 'main', tool: 'vitest' },
        { dependencies: ['vitest'], pattern: /(?:^|\/)vitest[.-]?setup[\w.-]*\.[cm]?[jt]sx?$/i, kind: 'test', tool: 'vitest' },
        { dependencies: ['vite', 'vitest'], pattern: /^vite\.config\.[cm]?[jt]s$/, kind: 'main', tool: 'vite' },
    ],
    expo: { dependencies: ['expo', 'expo-router'] },
    platformFiles: { dependencies: ['react-native', 'expo'], platforms: RN_PLATFORM_SUFFIXES },
};
//# sourceMappingURL=ts-entry-tables.js.map