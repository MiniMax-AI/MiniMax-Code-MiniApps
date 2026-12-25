/**
 * JSX elements that render their `href` on an `<a>` element.
 *
 * `<a href={x}>` runs a `javascript:` URL when clicked. So do the link and
 * button components of the common React UI libraries, which pass `href`
 * through to an `<a>` they render:
 *
 *   - reactstrap `Button` (an `<a>` when given `href`) and `NavLink`;
 *   - react-bootstrap `Button` (an `<a>` when given `href`), `Nav.Link` and
 *     `NavLink`;
 *   - MUI (`@mui/material`, `@material-ui/core`) `Button`, `IconButton`
 *     (ButtonBase renders its `LinkComponent`, an `<a>`, for `href` while
 *     `component` is `'button'`) and `Link`;
 *   - Next.js `Link` (`next/link`).
 *
 * A component counts only when the file imports it from that package: a local
 * `Button` is not one. A prop that picks the rendered element (`component`
 * for MUI, `as` for react-bootstrap, `tag` for reactstrap) keeps it a link
 * only when it names an element that still renders the `<a>`
 * (`<Link component="button">` renders a `<button>`).
 */
const A_ONLY = new Set(['a']);
const A_OR_BUTTON = new Set(['a', 'button']);
const MUI = {
    Button: { elementProp: 'component', linkValues: A_OR_BUTTON },
    IconButton: { elementProp: 'component', linkValues: A_OR_BUTTON },
    Link: { elementProp: 'component', linkValues: A_ONLY },
};
const REACT_BOOTSTRAP = {
    Button: { elementProp: 'as', linkValues: A_ONLY },
    NavLink: { elementProp: 'as', linkValues: A_ONLY },
    'Nav.Link': { elementProp: 'as', linkValues: A_ONLY },
};
/** Link components by package, keyed by exported name (`default` for a default export). */
const PACKAGES = {
    reactstrap: {
        Button: { elementProp: 'tag', linkValues: A_OR_BUTTON },
        NavLink: { elementProp: 'tag', linkValues: A_ONLY },
    },
    'react-bootstrap': REACT_BOOTSTRAP,
    '@mui/material': MUI,
    '@material-ui/core': MUI,
    'next/link': { default: { linkValues: A_ONLY } },
};
/** Packages whose docs also import components one per path (`@mui/material/Button`, `react-bootstrap/Button`). */
const PER_COMPONENT_PATH = /^(react-bootstrap|@mui\/material|@material-ui\/core)\/([A-Z]\w*)$/;
const RESOLVERS = new WeakMap();
function stringValue(n) {
    if (!n || n.type !== 'string')
        return null;
    return n.text.slice(1, -1);
}
function bindingsOf(root) {
    const out = new Map();
    for (let i = 0; i < root.namedChildCount; i++) {
        const stmt = root.namedChild(i);
        if (stmt?.type !== 'import_statement')
            continue;
        const spec = stringValue(stmt.childForFieldName('source'));
        if (!spec)
            continue;
        const perPath = PER_COMPONENT_PATH.exec(spec);
        const pkg = perPath ? perPath[1] : spec;
        const table = PACKAGES[pkg];
        if (!table)
            continue;
        const clause = stmt.namedChildren.find((c) => c?.type === 'import_clause');
        for (const c of clause?.namedChildren ?? []) {
            if (!c)
                continue;
            if (c.type === 'identifier') {
                // `import Link from 'next/link'`, `import Button from '@mui/material/Button'`,
                // `import Nav from 'react-bootstrap/Nav'`.
                const exported = perPath ? perPath[2] : 'default';
                const component = table[exported];
                if (component)
                    out.set(c.text, { kind: 'component', component, name: exported });
                else if (perPath)
                    out.set(c.text, { kind: 'member', pkg, name: exported });
            }
            else if (c.type === 'namespace_import') {
                const id = c.namedChildren.find((x) => x?.type === 'identifier');
                if (id)
                    out.set(id.text, { kind: 'namespace', pkg });
            }
            else if (c.type === 'named_imports') {
                for (const s of c.namedChildren) {
                    if (s?.type !== 'import_specifier')
                        continue;
                    const imported = s.childForFieldName('name')?.text ?? '';
                    const local = s.childForFieldName('alias')?.text ?? imported;
                    const component = table[imported];
                    if (component)
                        out.set(local, { kind: 'component', component, name: imported });
                    else
                        out.set(local, { kind: 'member', pkg, name: imported });
                }
            }
        }
    }
    return out;
}
function componentFor(nameNode, bindings) {
    if (nameNode.type === 'identifier') {
        const b = bindings.get(nameNode.text);
        return b?.kind === 'component' ? b.component : null;
    }
    if (nameNode.type !== 'member_expression')
        return null;
    const obj = nameNode.childForFieldName('object');
    const prop = nameNode.childForFieldName('property')?.text ?? '';
    if (obj?.type !== 'identifier')
        return null;
    const b = bindings.get(obj.text);
    if (!b)
        return null;
    // `<RS.Button>` with `import * as RS from 'reactstrap'`.
    if (b.kind === 'namespace')
        return PACKAGES[b.pkg]?.[prop] ?? null;
    // `<Nav.Link>` with `import { Nav } from 'react-bootstrap'`.
    if (b.kind === 'member')
        return PACKAGES[b.pkg]?.[`${b.name}.${prop}`] ?? null;
    return null;
}
/** The value of the JSX attribute `name` of an opening element: its string, `''` for an expression, or null when absent. */
function attributeValue(element, name) {
    for (const a of element.namedChildren) {
        if (a?.type !== 'jsx_attribute' || a.namedChild(0)?.text !== name)
            continue;
        const v = a.namedChild(1);
        return stringValue(v) ?? '';
    }
    return null;
}
/**
 * Whether the opening (or self-closing) JSX element `element` renders its
 * `href` on an `<a>`: an `<a>`, or one of the imported library components
 * above with no prop that renders another element.
 */
export function jsxElementRendersAnchor(element) {
    const nameNode = element.childForFieldName('name');
    if (!nameNode)
        return false;
    if (nameNode.text === 'a')
        return true;
    if (!/^[A-Z]/.test(nameNode.text))
        return false;
    let bindings = RESOLVERS.get(element.tree);
    if (!bindings) {
        bindings = bindingsOf(element.tree.rootNode);
        RESOLVERS.set(element.tree, bindings);
    }
    if (bindings.size === 0)
        return false;
    const component = componentFor(nameNode, bindings);
    if (!component)
        return false;
    if (!component.elementProp)
        return true;
    const picked = attributeValue(element, component.elementProp);
    return picked === null || component.linkValues.has(picked);
}
//# sourceMappingURL=jsx-link-components.js.map