/**
 * Circle-IR 3.0 TypeScript Type Definitions
 *
 * These types conform to docs/SPEC.md
 */
/**
 * Every taint-source category the engine can emit.
 *
 * Exported as a runtime array, not just a type, for two reasons: the
 * conformance test needs to check emitted values against it, and consumers
 * switching on `TaintSource.type` can build an exhaustive map from it instead
 * of hand-copying the list. An unmatched source type is a *silent* failure
 * downstream — it falls through to a default branch rather than throwing —
 * so having the set available at runtime is what makes that checkable.
 */
export const SOURCE_TYPES = [
    "http_param",
    "http_body",
    "http_header",
    "http_cookie",
    "http_path",
    "http_query",
    "io_input",
    "env_input",
    "db_input",
    "network_input",
    "file_input",
    "dom_input",
    "config_param",
    "interprocedural_param",
    "plugin_param",
    "constructor_field",
    "cli_arg",
    "file_upload",
    "http_response",
    "message_input",
    "navigation_param",
    "storage_input",
    "url_param",
    "user_input",
    "env_var",
];
/**
 * Every sink category the engine can emit.
 *
 * Exported as a runtime array for the same reason as `SOURCE_TYPES`: a
 * consumer switching on `TaintSink.type` can build an exhaustive map from it
 * rather than hand-copying, and an unmatched sink type is a silent
 * fall-through downstream (a severity gate that skips unknown types will
 * quietly stop applying its ceiling) rather than an error.
 */
export const SINK_TYPES = [
    "sql_injection",
    "nosql_injection",
    "command_injection",
    "path_traversal",
    "xss",
    "xxe",
    "deserialization",
    "ldap_injection",
    "xpath_injection",
    "ssrf",
    "open_redirect",
    "code_injection",
    "template_injection",
    "log_injection",
    "redos",
    "format_string",
    "crlf",
    "mass_assignment",
    "idor",
    "mybatis_mapper_call",
    "weak_random",
    "weak_hash",
    "weak_crypto",
    "insecure_cookie",
    "trust_boundary",
    "cache_poisoning",
    "prompt_injection",
    "insecure_storage",
    "prototype_pollution",
    "regex_dos",
    "unsafe_memory",
    "improper_type_validation",
    "external_taint_escape",
];
//# sourceMappingURL=index.js.map