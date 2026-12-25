/**
 * Java parameter types a web framework converts a request value to before the
 * handler runs.
 *
 * Spring MVC (`@RequestParam`, `@PathVariable`, `@RequestHeader`, …) and
 * JAX-RS (`@QueryParam`, `@PathParam`, …) bind a request string to the
 * parameter's declared type through a conversion service: a number, a
 * boolean, a `UUID` or a `java.time` value is parsed, and a string that does
 * not parse fails the request before the handler is called. Such a parameter
 * cannot carry attacker text (markup, SQL, a path) into the handler.
 */
const JAVA_NON_TEXT_PARAM_TYPE = /^(?:int|long|short|byte|double|float|boolean|char|Integer|Long|Short|Byte|Double|Float|Boolean|Character|BigDecimal|BigInteger|UUID|LocalDate|LocalDateTime|LocalTime|Instant|OffsetDateTime|ZonedDateTime|Date)$/;
/** Is a declared Java parameter type (simple or qualified) one the framework converts to a non-text value? */
export function isJavaNonTextParamType(typeText) {
    return JAVA_NON_TEXT_PARAM_TYPE.test((typeText ?? '').trim().replace(/^(?:[\w]+\.)+/, ''));
}
//# sourceMappingURL=java-param-types.js.map