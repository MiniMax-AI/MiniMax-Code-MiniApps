/**
 * Navigation queries — callers and callees, each answer carrying how it was
 * reached and each non-answer carrying why.
 *
 * This is an **additive** surface. `CrossFileResolver.resolveCall` and
 * `.findCallers` are untouched: the SAST passes and the taint corpora depend on
 * their exact behaviour, and a change there ships behind the corpora gates, not
 * with a navigation feature. So this module builds its own index from the same
 * IR and answers its own questions.
 *
 * What it does that `resolveCall` does not, and why each one is here:
 *
 *   - **A `record` receiver.** `resolveCall` cannot see a record because the
 *     default extraction emits no type for one. Asking `analyze` for
 *     `navigationTypes` fixes that upstream; this index then treats a record
 *     like any other class.
 *   - **A chained receiver.** `failed(this).feedback(x).output(y)` arrives with
 *     the receiver as an expression string. The chain is walked left to right,
 *     typing each step from the previous step's declared return type.
 *   - **A constructor.** `new Widget()` arrives as a call named `Widget` with
 *     no receiver. It is bound to `app.Widget.<init>`. An explicit
 *     `super(…)` or `this(…)` arrives as a constructor call named `super` or
 *     `this`, naming the superclass or the enclosing type, and binds the same
 *     way.
 *   - **A nested type's static import.** `import static app.Outer.Inner.make`
 *     names `app.Outer.Inner.make`, which only matches a symbol table that
 *     kept the nesting — hence `TypeInfo.enclosing_type`.
 *
 * Those four are not a wish list: they are every shape found by auditing the
 * 8,015 call sites `resolveCall` leaves unanswered in a 405-file Java
 * repository, of which 7,246 are correctly unanswered (the target is outside
 * the tree) and 455 are these.
 *
 * Two more, found by asking for the callers of overloaded and of overridden
 * methods in a 6,900-file Java repository, where every such answer was wrong:
 *
 *   - **Overloads.** A call binds to one overload, chosen the way the compiler
 *     chooses — by arity, then by argument types in the compiler's three
 *     phases, then the most specific — and only where the types read off the
 *     source make the choice certain. Where they do not, the site is
 *     `unresolved` with `overload-ambiguous` and the candidates. A symbol may
 *     carry a parameter list to ask about one overload; a query without one
 *     on an overloaded method gets its answers grouped per overload.
 *   - **Dispatch.** A call through a supertype's declaration can land on an
 *     override, and a call to an override is a caller of the operation it
 *     overrides. Both are answered `polymorphic`, with `via` naming what the
 *     site binds to, and the query's `scope` says what dispatch it cannot see.
 *
 * What it deliberately does **not** do: invent a receiver type, or an
 * argument type. Where no type is known the answer is `inferred`, ambiguous,
 * or absent, and `inferred` is a permanent floor — see `Tier`.
 */
import type { CircleIR, SupportedLanguage } from '../types/index.js';
import type { NavigationAnswer, Query, QueryKind, QueryOptions, Tier, UnresolvedReason } from './types.js';
/** One file's input to the index. `ir` must come from `analyze` with `navigationTypes`. */
export interface NavigationFile {
    path: string;
    language: SupportedLanguage;
    ir: CircleIR;
    /** The file's text. Only used to put the source line on a site. */
    source?: string;
    /**
     * A content hash for this file. Supplied, or derived from `source`. With
     * `BuildOptions.cache` set, a file whose hash is unchanged is not re-indexed.
     */
    contentHash?: string;
}
export interface BuildOptions {
    /**
     * Reuse per-file index records across builds, keyed by content hash and by
     * this module's own version marker. Minimal by design — enough to keep a
     * trial's answers fresh between edits; the incremental workspace index is a
     * separate piece of work.
     */
    cache?: boolean;
    /** Paths left out of the index, each with the reason, reported in `scope.excluded`. */
    excluded?: Array<{
        pattern: string;
        reason: string;
    }>;
    /** Wall time the caller spent parsing, so `timing.parseMs` is not a guess. */
    parseMs?: number;
}
/** A call target located by file and declaration line (`callSites`). */
export interface IndexedTarget {
    file: string;
    /** The declaration's first line (annotations included), as the IR reports it. */
    line: number;
    name: string;
    fqn: string;
    /** The target is the type itself (a constructor it does not declare). */
    type?: true;
}
/** One call site, bound or not (`callSites`). */
export type IndexedCallSite = {
    site: {
        file: string;
        line: number;
        col: number;
    };
    methodName: string;
    kind: 'bound';
    tier: Tier;
    declaring: IndexedTarget;
    bodies: IndexedTarget[];
} | {
    site: {
        file: string;
        line: number;
        col: number;
    };
    methodName: string;
    kind: 'unresolved';
    reason: UnresolvedReason;
    /** `external` sites: the type outside the tree the call lands on, qualified through the file's imports where they say. */
    receiver?: string;
};
export declare function buildNavigationIndex(files: NavigationFile[], options?: BuildOptions): NavigationIndex;
export declare class NavigationIndex {
    private readonly files;
    private readonly typesByFqn;
    private readonly typesBySimpleName;
    /** Every method name declared anywhere in the tree — "is the target in scope at all?" */
    private readonly declaredNames;
    /** Package prefixes of the indexed files, longest first. */
    private readonly projectPackages;
    private readonly scope;
    private readonly indexMs;
    private readonly parseMs;
    /** Direct subtypes, by supertype FQN. */
    private readonly subtypes;
    /** A call's binding, once made. The index is immutable, so it never goes stale. */
    private readonly bindings;
    /** Calls by `line:column`, per file, built on first use. */
    private readonly callsAt;
    constructor(input: NavigationFile[], options: BuildOptions);
    /**
     * Every call site that calls `symbol`, with how each was bound, plus every
     * site that calls something of that *name* and could not be bound, with why.
     *
     * The second list is the point. A name-only search on a 405-file repository
     * reported 147 callers of one method where the right answer was 0 `exact`,
     * 69 unverified and 78 contradicted by the resolver's own receiver type. Here
     * the 78 do not appear as answers at all, and the 69 arrive labelled.
     *
     * An overloaded method is answered per overload: with a parameter list in
     * the symbol, for that overload alone; without one, for every overload,
     * grouped and labelled, with a `note` saying so.
     */
    resolveCallers(query: Query, opts?: QueryOptions): NavigationAnswer;
    /** Every call made from inside `symbol`'s body, bound the same way. */
    resolveCallees(query: Query, opts?: QueryOptions): NavigationAnswer;
    /**
     * Every call site in the index, bound — the whole-program view of what
     * `resolveCallees` answers one method at a time, with each target located
     * by file and declaration line so a caller can key it to its own
     * declaration ids. Additive: no query path changes.
     *
     * A `bound` site names the member its receiver's static type declares
     * (`declaring`) and, on `polymorphic`, every body that could run
     * (`bodies`, the overload with the declaring member's signature where it
     * has one). Anything else is `unresolved` with the same reason a query
     * would give.
     */
    /**
     * Every type in the tree that extends or implements `fqn`, directly or through other
     * types in the tree (cognium-dev#1092: the bound of a reflective load). `fqn` may be
     * outside the tree (`java.security.Provider`); a supertype the declaring file could not
     * resolve is keyed by its simple name, so that is tried too.
     */
    subtypesOf(fqn: string): string[];
    /** Whether `fqn` is a type declared in the tree. */
    hasType(fqn: string): boolean;
    callSites(): IndexedCallSite[];
    /** The type outside the tree an `external` site lands on: its receiver, the constructed type, or a static import's owner. */
    private foreignTypeOf;
    private targetOf;
    /**
     * The symbol a call site names, so a caller holding a line of code can ask
     * the same question as a caller holding a name.
     *
     * Keyed on `(file, line, methodName)` and **not** on a column: a chained
     * expression reports several calls at one line and column, so a column
     * cannot address one of them. The method name is what completes the key.
     *
     * For `callers` the symbol is the call's own target — "who else calls what
     * this line calls". For `callees` it is the method whose body holds the
     * line — "what does the method I am looking at call". Either carries a
     * parameter list when the name is overloaded, so the follow-up query asks
     * about that overload alone. Returns nothing when the site names no call,
     * when the call cannot be bound to one target, or when the name is written
     * twice on one line, which the key cannot separate.
     */
    symbolAt(file: string, line: number, methodName: string, kind: QueryKind): string | undefined;
    /** `bindCall`, reduced to what callers outside the query paths need. */
    private symbolOfCall;
    /**
     * Bind one call site to a target, to several candidates, or to nothing.
     *
     * The order matters and is the whole contract: a receiver type is sought
     * first, and only when none can be had does a name-only bind happen, which
     * is labelled `inferred` and never anything better. Within the type the
     * receiver names, the overload is chosen by `selectOverload`, and a choice
     * it cannot make is `ambiguous`, not a pick.
     */
    private bindCall;
    private bindUncached;
    /** Bind `call` to a member of `fqn` or of a supertype of it, choosing the overload. */
    private bindInType;
    /**
     * The tier for a target, once the declaring type is known.
     *
     * Every path to an answer goes through here, which is the point: the
     * body-required rule was added in one place and the first graded record
     * found it missing from another. `exact` is a promise that the target named
     * is the code that runs, so it needs two things — the declaring type known,
     * and the declaration **having a body**. An abstract member satisfies only
     * the first; what runs there is a subclass's body or a lambda, never the
     * member named. The target stays the declaring member, which is what a
     * static resolver answers; only the tier changes.
     *
     * A `super.m()` call is not dispatched: it runs the body it names, whatever
     * overrides it below.
     */
    private tierFor;
    /**
     * `new Widget()` → `app.Widget.<init>`, with the constructor chosen like any
     * overload. An explicit constructor invocation (`super(…)` / `this(…)`)
     * binds the same way, to the class the extractor names for it.
     */
    private bindConstructor;
    /**
     * The overloads of `name` a receiver of type `fqn` can see: its own, then
     * its supertypes', nearest first, leaving out any a nearer type overrides.
     */
    private visibleOverloads;
    /** The declarations of `name` on `t` itself. `<init>` is its constructors. */
    private declaredOverloads;
    /**
     * Choose the overload a call invokes, the way the compiler does — or say
     * that the types read off the source do not decide it.
     *
     * Arity first. Then the compiler's three phases: without boxing or
     * varargs, with boxing, with varargs. In the first phase that has any
     * applicable overload, the most specific one wins. Every argument type here
     * is a lower bound on what is known — an argument that cannot be typed fits
     * anything — so the rule is applied only where it is sound: an overload is
     * picked when it is **certainly** applicable and more specific than every
     * overload that **might** be. Anything less is `ambiguous`.
     */
    private selectOverload;
    /** Whether `c` applies to arguments of these types in compiler phase 1, 2 or 3. */
    private applicable;
    /**
     * `m` is more specific than `o`: each of its parameter types fits the other's.
     *
     * A reference parameter type of `m` that is the argument's own type also
     * counts where it only possibly fits `o`'s: whenever `o` applies, the
     * argument's type, which is `m`'s, is a subtype of `o`'s there, so in every
     * case where `o` competes `m` is the more specific. That settles
     * `this(ctx, copy, (String) null)` against a `ResultSet` overload when
     * `copy`'s class has a supertype outside the tree. An argument of a
     * narrower type than `m`'s parameter is not the same question and stays
     * undecided.
     */
    private moreSpecific;
    /**
     * Whether a value of type `a` can be passed as `p` — certainly, possibly,
     * or certainly not. `a === null` is an argument that could not be typed.
     */
    private fits;
    /** Reference to reference: subtyping, as far as the tree and the JDK table know it. */
    private refFits;
    /** Is `t` certainly a type outside this tree? */
    private isKnownForeignRef;
    /** Is `t` a type declared in this tree? */
    private isProjectRef;
    /** Every supertype of a project type, split into what the tree holds and what it does not. */
    private supertypesOf;
    /** A type name that certainly names something outside the tree. */
    private isKnownForeign;
    /**
     * The static type of one argument, or `null` when it cannot be known. The
     * extractor types what the syntax and the declarations in scope say; an
     * argument that is itself a call is typed here by binding that call and
     * reading the chosen overload's return type.
     */
    private argumentType;
    /**
     * The type a generated `getX()` / `isX()` returns on `fqn`: the written
     * type of field `x`, with the type that declares the field.
     */
    private generatedGetterType;
    /**
     * A member's written type as seen from a receiver of type `from`: a type
     * parameter of the declaring type is replaced by the argument the
     * superclass chain from `from` up to it supplies — `Loan extends
     * Base<Long>` makes `Base<T>.getId()`'s `T` a `Long`. Returns the text and
     * the file it must be resolved in, or nothing when a type parameter is
     * left unbound.
     */
    private substitute;
    /** The outermost call named `name` that starts at `line:column` in `rec`. */
    private callAt;
    /** A written type, resolved from one file's point of view. */
    private typeRef;
    /** Whether overload `o` of `owner` is what a query's parameter list names. */
    private signatureMatches;
    /** Whether a declared parameter type is the one a query wrote. */
    private sameAsWritten;
    /**
     * Same name and same parameter types: one overrides the other, as the
     * compiler decides it. Within one type that is the erasure, which the
     * compiler requires to differ between two declarations. Between a type and
     * its supertype, the supertype's parameter types are first read through the
     * subtype's supertype clauses — `Fn<T>.apply(T)` is `apply(String)` to a
     * class implementing `Fn<String>`, and `apply(T)` to one implementing
     * `Fn<T>`, which then does not override it with `apply(Collection<T>)` —
     * and the erasures compared. Between types neither of which is known to
     * extend the other, a type variable still matches whatever its erasure
     * admits.
     */
    private sameErasure;
    /** Whether `sub`'s declaration has `sup`'s parameter types as `sub`'s type sees them, erased. */
    private overridesBySubstitution;
    /** A candidate's parameter types, each type variable carrying its erasure. */
    private paramRefs;
    /**
     * `c`'s parameter types as a call on `self` — the enclosing type, as an
     * implicit, `this.` or `super.` receiver — sees them: a variable of the
     * declaring type is that of `self` when `self` declares it, and what
     * `self`'s supertype clauses fill it with when it is inherited
     * (`Lru extends Base<String>` makes `Base<K>.put(K)` a `put(String)`).
     */
    private paramRefsFrom;
    /**
     * An argument's written type at a call site: a type variable of the
     * enclosing method or type carries its erasure.
     */
    private callSiteRef;
    /** One written parameter (or return) type of `c`, from its declaring file's point of view. */
    private paramRef;
    /** A written type, with the erasure `eraseWritten` found for it when it is a type variable. */
    private withErasure;
    /** The type variables visible in a member of `owner` (`overload`), innermost first. */
    private scopeOf;
    /**
     * How a site bound to `owner.overload` reaches `target`'s overload, if it
     * does: through a supertype's declaration the target overrides, or by
     * calling an override of the target.
     */
    private dispatchRelation;
    /** Whether calls to `o` on `t` can dispatch anywhere but `t`'s own body. */
    private dispatchIsOpen;
    /** `a` is `b` or a subtype of it, by the edges the tree holds. */
    private isSubtype;
    /** The query's scope, with what dispatch it cannot see said out loud. */
    private dispatchScope;
    /**
     * The receiver's static type, where it can be had without inventing one.
     *
     * Four sources, in order of how much they are trusted: the extractor's own
     * fully-qualified answer, its simple-name answer resolved through this file's
     * imports, a chain of calls whose declared return types can be walked, and a
     * bare type name used as a static receiver.
     */
    private receiverTypeOf;
    /**
     * The type a receiver *expression* evaluates to.
     *
     * `Builder.of().step("a")` is typed by resolving `Builder`, then taking
     * `of`'s declared return type, then `step`'s. A step whose return type is
     * unknown ends the walk and the whole expression is untyped — a half-walked
     * chain is not a type. So does a step whose overloads of that arity
     * disagree on what they return.
     */
    private typeOfExpression;
    /**
     * The return type of `name` called with `argc` arguments on `fqn`, when
     * every overload of that arity agrees on it.
     */
    private returnTypeAt;
    /** The owner named by a static import of this call's method. */
    private staticOwnerFor;
    private enclosingTypeOf;
    /** The innermost declared type whose line range holds `line`. */
    private enclosingTypeAt;
    /** The method whose body holds `line`, with a parameter list when its name is overloaded. */
    private methodAt;
    /** Find `method` on `fqn` or on a supertype of it, inside the tree. */
    private lookupThroughHierarchy;
    /**
     * Whether a declaration carries no body, so nothing it names can run.
     *
     * A class method says so itself: `abstract` is in its modifiers. An
     * interface method does not — the Java extraction reports no modifiers for
     * either an abstract member or a `default` one — so the declaration line is
     * read from the source, where `default` and `static` are the only two ways
     * an interface member can have a body. `default` and `static` precede the
     * return type, so they are on the declaration's first line.
     *
     * With no source supplied, an interface member is treated as body-less.
     * That is the conservative direction: it costs an answer its `exact` label
     * and never grants one.
     */
    private isBodyless;
    /**
     * Types in the tree that declare a **runnable** override of `o` and are
     * `fqn` or below it.
     *
     * "Runnable" is the whole of it: `candidates` answers "which body could
     * run", so an abstract declaration does not belong there even when it is
     * the type the walk started from. An `abstract class Base { abstract step(); }`
     * with nothing overriding `step` has no candidates, and saying so is the
     * honest answer — listing `Base.step` would name a body that does not exist.
     */
    private implementorsWith;
    /** The one type in the tree declaring `name`, or nothing if it is not unique. */
    private uniqueByName;
    /** A simple or qualified type name, resolved from one file's point of view. */
    private resolveTypeRecord;
    /**
     * The class an explicit constructor invocation constructs.
     *
     * `this(…)`: the enclosing type, which the extractor names exactly.
     *
     * `super(…)`: the superclass as written, resolved the way Java resolves a
     * name in the class's `extends` clause.
     *
     * 1. A member type of an enclosing type, innermost first: declared there or
     *    inherited from a supertype in the tree. The class's own members are
     *    not in scope in its own `extends` clause. A member type hides an
     *    imported or same-package type with the same name.
     * 2. An exact name, an import, the same package.
     * 3. The extractor's qualified name. For an implicitly imported `java.lang`
     *    type it is outside the tree, so `extends Exception` stays
     *    `java.lang.Exception` even when some package in the tree declares an
     *    `Exception`.
     * 4. A type one of the file's wildcard imports names (`import a.b.*`, or
     *    `import a.Outer.*` for its member types), when exactly one does.
     *
     * Anything else is left unbound. A type nested somewhere else in the file
     * is not in scope. A type of the same simple name elsewhere in the tree
     * that no import names may not be the one meant: the name can come from a
     * wildcard package outside the tree, from `java.lang`, or from a supertype
     * outside the tree.
     */
    private invokedConstructorType;
    /**
     * `name` (`Node`, or `Node.Leaf`) as a member type in scope inside the type
     * at nesting path `inType` (`Tree.Leaf`) of this file. The types enclosing
     * it are searched innermost first, the type itself excluded. Each is
     * searched with its supertypes in the tree, so an inherited member type
     * counts. Present when the first part of `name` is such a member;
     * `type` is then the declaration, or undefined when the rest of `name` is
     * not in the tree. Absent when no enclosing type has that member.
     */
    private memberTypeInScope;
    /** `fqn`, or the nearest of its supertypes in the tree, that has a member type `name`. */
    private memberTypeOwner;
    /**
     * `anywhere`: also a type nested in a type of this file, then a simple name
     * declared once in the whole tree. Off, only an exact name, an import and
     * the same package.
     */
    private resolveTypeName;
    /**
     * Why a site in range produced no answer.
     *
     * Every branch rests on something read from the source, not on a default.
     * `unknown` is the honest end of the list: the target is in the tree and this
     * index failed to bind it, which is a different claim from the other five and
     * is reported as its own share.
     */
    private reasonFor;
    /** `@Getter`/`@Setter`/`@Data`/`@Builder` would add this member. */
    private wouldBeGenerated;
    /** `Email.builder().title(...)` — a builder setter named after a field. */
    private builderChainWouldGenerate;
    private isProjectFqn;
    private parses;
    /** A site whose method name could be the one asked for. */
    private nameCouldMatch;
    private querySymbol;
    private siteOf;
    private finish;
}
//# sourceMappingURL=navigation-index.d.ts.map