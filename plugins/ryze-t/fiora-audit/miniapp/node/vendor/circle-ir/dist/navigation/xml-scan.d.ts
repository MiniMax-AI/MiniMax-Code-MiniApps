/**
 * A small, tolerant XML reader for registering files passed in as text
 * (deployment descriptors, plug-in manifests, component descriptions).
 *
 * It builds an element tree with attributes, direct text and the 1-based
 * line / 0-based column of each start tag. Comments, processing
 * instructions, `DOCTYPE` declarations (with an internal subset) and CDATA
 * sections are understood; the five predefined entities and character
 * references are decoded. Namespaces are not resolved: `name` is the local
 * part of a tag (`scr:component` → `component`). It never throws and is
 * linear in the input: malformed input yields whatever was read up to the
 * point it stops making sense, and nesting past `XML_MAX_DEPTH` stops it.
 * Tolerated beyond XML: unquoted attribute values, `/ >`, and junk inside a
 * tag (the tag closes at the next `>`).
 */
export interface XmlElement {
    /** The tag's local name (any `prefix:` removed). */
    name: string;
    /** Attributes as written (prefixes kept), values decoded. */
    attrs: ReadonlyMap<string, string>;
    children: XmlElement[];
    /** The element's own text (not its children's), decoded, untrimmed. */
    text: string;
    /** 1-based line of the start tag. */
    line: number;
    /** 0-based column of the start tag. */
    col: number;
}
/**
 * The deepest element kept. Registering files nest a handful of levels; past
 * this the input is not one, and reading stops with what was built so far.
 */
export declare const XML_MAX_DEPTH = 256;
/** The top-level elements of `text` (normally one, the document element). Linear in the input. */
export declare function parseXml(text: string): XmlElement[];
/** Every element of the trees in document order (each element before its children). */
export declare function xmlElements(roots: readonly XmlElement[]): Generator<XmlElement>;
/** The trimmed text of the first child named `name`, or `undefined`. */
export declare function childText(el: XmlElement, name: string): string | undefined;
//# sourceMappingURL=xml-scan.d.ts.map