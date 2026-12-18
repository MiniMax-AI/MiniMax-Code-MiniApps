// MiniMax Pet — build-time micromark + mdast extension for `<deliver-assets>`.
// Bundled into `miniapp/client/vendor/markdown.mjs` by `tools/build-markdown.mjs`.
//
// Why this lives in the tokenizer instead of post-hoc string/AST patching:
// CommonMark §4.6 treats `<deliver-assets>` and `</deliver-assets>` as Type-7 HTML tags,
// which cannot interrupt paragraphs and, when alone on a line, swallow all following lines
// until the next blank line (hiding trailing inline code, fences, and link definitions).
// Recognizing validated `<deliver-assets>...</deliver-assets>` blocks directly in micromark
// preserves native container continuation (`>`, lists, 4-space indented code, fences),
// inline code spans, comments, and literal HTML tags in a single full-document parse.

import { blankLine } from 'micromark-core-commonmark';
import { factorySpace } from 'micromark-factory-space';
import {
  asciiAlpha,
  asciiAlphanumeric,
  asciiPunctuation,
  markdownLineEnding,
  markdownLineEndingOrSpace,
  markdownSpace,
} from 'micromark-util-character';
import { htmlBlockNames, htmlRawNames } from 'micromark-util-html-tag-name';
import { subtokenize } from 'micromark-util-subtokenize';

const OPEN_DELIVERY = '<deliver-assets>';
const CLOSE_DELIVERY = '</deliver-assets>';
const OPEN_MEDIA = '<media';
const LITERAL_TAG_NAMES = new Set(['pre', 'code', 'textarea', 'script', 'style']);

const lowerAscii = (code) => (code !== null && code >= 65 && code <= 90 ? code + 32 : code);

function parseMediaTag(rawTag) {
  const match = /^<media\b((?:[^"'<>]|"[^"]*"|'[^']*')*)\/>$/iu.exec(rawTag.trim());
  if (!match) return null;
  const fields = new Map();
  for (const [, name, double, single] of match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    fields.set(name.toLowerCase(), double ?? single);
  }
  const path = fields.get('src') || '';
  const name = path.split(/[/\\]/u).at(-1) || '';
  const caption = (fields.get('caption') || '').trim();
  const image = fields.get('type')?.toLowerCase() === 'image' || /\.(?:png|jpe?g|webp|gif|svg)$/iu.test(path);
  return { name, caption, image };
}

const nonLazyContinuation = {
  partial: true,
  tokenize(effects, ok, nok) {
    const self = this;
    return start;
    function start(code) {
      if (code === null || !markdownLineEnding(code)) return nok(code);
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return after;
    }
    function after(code) {
      return self.parser.lazy[self.now().line] ? nok(code) : ok(code);
    }
  },
};

const blankLineBefore = {
  partial: true,
  tokenize(effects, ok, nok) {
    return start;
    function start(code) {
      if (code === null || !markdownLineEnding(code)) return nok(code);
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return effects.check(blankLine, ok, nok);
    }
  },
};

const closeDeliveryTagConstruct = {
  partial: true,
  tokenize(effects, ok, nok) {
    let index = 0;
    return start;
    function start(code) {
      effects.enter('deliveryTag');
      return matchChar(code);
    }
    function matchChar(code) {
      if (code === null || lowerAscii(code) !== CLOSE_DELIVERY.charCodeAt(index)) return nok(code);
      effects.consume(code);
      index++;
      if (index === CLOSE_DELIVERY.length) {
        effects.exit('deliveryTag');
        return ok;
      }
      return matchChar;
    }
  },
};

// Matches `<deliver-assets> whitespace* (<media .../> whitespace*)+ </deliver-assets>`
// across non-lazy container lines (including internal blank lines).
const deliveryBodyConstruct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const self = this;
    const startOffset = self.now().offset;
    const failed = (self.parser._failedDeliveries ||= new Set());
    let index = 0;
    let mediaCount = 0;
    let quote = 0;

    return start;

    function fail(code) {
      failed.add(startOffset);
      return nok(code);
    }

    function start(code) {
      if (failed.has(startOffset)) return nok(code);
      effects.enter('delivery');
      effects.enter('deliveryTag');
      return openTag(code);
    }

    function openTag(code) {
      if (code === null || lowerAscii(code) !== OPEN_DELIVERY.charCodeAt(index)) return fail(code);
      effects.consume(code);
      index++;
      if (index === OPEN_DELIVERY.length) {
        effects.exit('deliveryTag');
        return betweenTags;
      }
      return openTag;
    }

    function betweenTags(code) {
      if (markdownSpace(code)) {
        return factorySpace(effects, betweenTags, 'deliverySpace')(code);
      }
      if (markdownLineEnding(code)) {
        return effects.attempt(nonLazyContinuation, betweenTags, fail)(code);
      }
      if (code === 60) {
        return effects.attempt(closeDeliveryTagConstruct, afterCloseTag, startMediaTag)(code);
      }
      return fail(code);
    }

    function afterCloseTag(code) {
      if (mediaCount < 1) return fail(code);
      effects.exit('delivery');
      return ok(code);
    }

    function startMediaTag(code) {
      index = 0;
      effects.enter('deliveryMediaItem');
      effects.enter('deliveryMediaChunk');
      return mediaName(code);
    }

    function mediaName(code) {
      if (code === null || lowerAscii(code) !== OPEN_MEDIA.charCodeAt(index)) return fail(code);
      effects.consume(code);
      index++;
      return index === OPEN_MEDIA.length ? afterMediaName : mediaName;
    }

    function afterMediaName(code) {
      if (markdownSpace(code) || markdownLineEnding(code) || code === 47) return mediaAttrs(code);
      return fail(code);
    }

    function mediaAttrs(code) {
      if (code === 34 || code === 39) {
        quote = code;
        effects.consume(code);
        return mediaQuoted;
      }
      if (code === 47) {
        effects.consume(code);
        return mediaSelfClose;
      }
      if (markdownLineEnding(code)) {
        effects.exit('deliveryMediaChunk');
        return effects.attempt(nonLazyContinuation, resumeMediaAttrsAfterNewline, fail)(code);
      }
      if (code === null || code === 60 || code === 62) return fail(code);
      effects.consume(code);
      return mediaAttrs;
    }

    function resumeMediaAttrsAfterNewline(code) {
      if (markdownLineEnding(code)) {
        return effects.attempt(nonLazyContinuation, resumeMediaAttrsAfterNewline, fail)(code);
      }
      effects.enter('deliveryMediaChunk');
      return mediaAttrs(code);
    }

    function mediaQuoted(code) {
      if (code === quote) {
        effects.consume(code);
        quote = 0;
        return mediaAttrs;
      }
      if (markdownLineEnding(code)) {
        effects.exit('deliveryMediaChunk');
        return effects.attempt(nonLazyContinuation, resumeMediaQuotedAfterNewline, fail)(code);
      }
      if (code === null) return fail(code);
      effects.consume(code);
      return mediaQuoted;
    }

    function resumeMediaQuotedAfterNewline(code) {
      if (markdownLineEnding(code)) {
        return effects.attempt(nonLazyContinuation, resumeMediaQuotedAfterNewline, fail)(code);
      }
      effects.enter('deliveryMediaChunk');
      return mediaQuoted(code);
    }

    function mediaSelfClose(code) {
      if (code !== 62) return fail(code);
      effects.consume(code);
      effects.exit('deliveryMediaChunk');
      effects.exit('deliveryMediaItem');
      mediaCount++;
      return betweenTags;
    }
  },
};

// Lookahead inside a Type-6/7 HTML flow block (`<div>...</div>`) or standalone `<code>` for a
// closed `<!-- ... -->` comment or closed `<(pre|code|textarea|script|style)\b...> ... </\1\s*>`
// literal region across non-lazy container lines (including internal blank lines).
function createFlowLiteralRegionLookahead(onEnd, specificTag = null) {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      let tagName = '';
      let quote = 0;
      let closeName = '';
      let outerOpen = false;
      let probeOpen = false;

      function take(code) {
        if (!outerOpen) {
          effects.enter('deliveryProbeOuter');
          outerOpen = true;
        }
        if (!probeOpen) {
          effects.enter('deliveryProbe');
          probeOpen = true;
        }
        effects.consume(code);
      }

      function closeProbe() {
        if (probeOpen) {
          effects.exit('deliveryProbe');
          probeOpen = false;
        }
      }

      function closeAllProbes() {
        closeProbe();
        if (outerOpen) {
          effects.exit('deliveryProbeOuter');
          outerOpen = false;
        }
      }

      function nextLine(nextState, code) {
        closeProbe();
        return effects.attempt(nonLazyContinuation, nextState, nok)(code);
      }

      return start;

      function start(code) {
        if (code !== 60) return nok(code);
        take(code);
        return afterLessThan;
      }

      function afterLessThan(code) {
        if (!specificTag && code === 33) {
          take(code);
          return bang1;
        }
        if (asciiAlpha(code)) {
          const ch = lowerAscii(code);
          if (specificTag && ch !== specificTag.charCodeAt(0)) return nok(code);
          tagName = String.fromCharCode(ch);
          take(code);
          return openName;
        }
        return nok(code);
      }

      function bang1(code) {
        if (code !== 45) return nok(code);
        take(code);
        return bang2;
      }

      function bang2(code) {
        if (code !== 45) return nok(code);
        take(code);
        return commentBody;
      }

      function commentBody(code) {
        if (code === null) return nok(code);
        if (code === 45) {
          take(code);
          return commentDash1;
        }
        if (markdownLineEnding(code)) return nextLine(commentBody, code);
        take(code);
        return commentBody;
      }

      function commentDash1(code) {
        if (code === 45) {
          take(code);
          return commentDash2;
        }
        return commentBody(code);
      }

      function commentDash2(code) {
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        if (code === 45) {
          take(code);
          return commentDash2;
        }
        return commentBody(code);
      }

      function openName(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          tagName += String.fromCharCode(lowerAscii(code));
          take(code);
          return openName;
        }
        const allowed = specificTag ? tagName === specificTag : LITERAL_TAG_NAMES.has(tagName);
        if (!allowed) return nok(code);
        if (code === 62 || code === 47 || markdownLineEndingOrSpace(code)) return openAttrs(code);
        return nok(code);
      }

      function openAttrs(code) {
        if (code === 34 || code === 39) {
          quote = code;
          take(code);
          return openQuoted;
        }
        if (code === 47) {
          take(code);
          return openSlash;
        }
        if (code === 62) {
          take(code);
          return specificTag ? afterSpecificOpenTag : elementBody;
        }
        if (markdownLineEnding(code)) return nextLine(openAttrs, code);
        if (code === null || code === 60) return nok(code);
        take(code);
        return openAttrs;
      }

      function afterSpecificOpenTag(code) {
        if (markdownSpace(code)) {
          take(code);
          return afterSpecificOpenTag;
        }
        if (markdownLineEnding(code)) return nextLine(elementBody, code);
        return nok(code);
      }

      function openQuoted(code) {
        if (code === quote) {
          take(code);
          quote = 0;
          return openAttrs;
        }
        if (markdownLineEnding(code)) return nextLine(openQuoted, code);
        if (code === null) return nok(code);
        take(code);
        return openQuoted;
      }

      function openSlash(code) {
        // Self-closing `<pre/>` has no body to protect.
        if (code === 62) return nok(code);
        return openAttrs(code);
      }

      function elementBody(code) {
        if (code === null) return nok(code);
        if (code === 60) {
          take(code);
          return maybeCloseSlash;
        }
        if (markdownLineEnding(code)) return nextLine(elementBody, code);
        take(code);
        return elementBody;
      }

      function maybeCloseSlash(code) {
        if (code === 47) {
          take(code);
          closeName = '';
          return closeTagName;
        }
        return elementBody(code);
      }

      function closeTagName(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          if (closeName.length < 16) closeName += String.fromCharCode(lowerAscii(code));
          take(code);
          return closeTagName;
        }
        if (closeName === tagName) return closeTagSpace(code);
        return elementBody(code);
      }

      function closeTagSpace(code) {
        if (markdownSpace(code)) {
          take(code);
          return closeTagSpace;
        }
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        return elementBody(code);
      }
    },
  };
}

function makeParagraphContinuation(plain) {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      return startLookahead;

      function finishOk(code) {
        if (plain) self.parser._plainContinuation = false;
        return ok(code);
      }

      function finishNok(code) {
        if (plain) self.parser._plainContinuation = false;
        return nok(code);
      }

      function startLookahead(code) {
        if (plain) self.parser._plainContinuation = true;
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return factorySpace(effects, prefixed, 'linePrefix');
      }

      function prefixed(code) {
        if (code === null || markdownLineEnding(code)) return finishNok(code);
        const tail = self.events[self.events.length - 1];
        if (
          !self.parser.constructs.disable.null.includes('codeIndented')
          && tail
          && tail[1].type === 'linePrefix'
          && tail[2].sliceSerialize(tail[1], true).length >= 4
        ) {
          return finishOk(code);
        }
        return effects.interrupt(self.parser.constructs.flow, finishNok, finishOk)(code);
      }
    },
  };
}

const ordinaryContinuation = makeParagraphContinuation(false);
const plainContinuation = makeParagraphContinuation(true);

function createBacktickIndexer(outRuns) {
  return {
    partial: true,
    tokenize(effects, _ok, nok) {
      const self = this;
      let runStart = -1;
      let runWidth = 0;
      let outerOpen = false;
      let probeOpen = false;

      function take(code) {
        if (!outerOpen) {
          effects.enter('deliveryProbeOuter');
          outerOpen = true;
        }
        if (!probeOpen) {
          effects.enter('deliveryProbe');
          probeOpen = true;
        }
        effects.consume(code);
      }

      function closeProbe() {
        if (probeOpen) {
          effects.exit('deliveryProbe');
          probeOpen = false;
        }
      }

      function closeAllProbes() {
        closeProbe();
        if (outerOpen) {
          effects.exit('deliveryProbeOuter');
          outerOpen = false;
        }
      }

      return scan;

      function flushRun() {
        if (runWidth > 0) {
          outRuns.push({ start: runStart, end: self.now().offset, width: runWidth });
          runStart = -1;
          runWidth = 0;
        }
      }

      function scan(code) {
        if (code === 96) {
          if (runWidth === 0) runStart = self.now().offset;
          runWidth++;
          take(code);
          return scan;
        }
        flushRun();
        if (code === null) return nok(code);
        if (markdownLineEnding(code)) {
          closeProbe();
          return effects.check(plainContinuation, consumeNewline, nok)(code);
        }
        take(code);
        return scan;
      }

      function consumeNewline(code) {
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return scan;
      }
    },
  };
}

// Lookahead within the current paragraph window for `<!-- ... -->` or
// `<(pre|code|textarea|script|style)\b...> ... </\1\s*>`.
function createInlineLiteralLookahead(onEnd) {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      let tagName = '';
      let quote = 0;
      let closeName = '';
      let outerOpen = false;
      let probeOpen = false;

      function take(code) {
        if (!outerOpen) {
          effects.enter('deliveryProbeOuter');
          outerOpen = true;
        }
        if (!probeOpen) {
          effects.enter('deliveryProbe');
          probeOpen = true;
        }
        effects.consume(code);
      }

      function closeProbe() {
        if (probeOpen) {
          effects.exit('deliveryProbe');
          probeOpen = false;
        }
      }

      function closeAllProbes() {
        closeProbe();
        if (outerOpen) {
          effects.exit('deliveryProbeOuter');
          outerOpen = false;
        }
      }

      function nextLine(nextState, code) {
        closeProbe();
        return effects.check(plainContinuation, (nl) => {
          effects.enter('lineEnding');
          effects.consume(nl);
          effects.exit('lineEnding');
          return nextState;
        }, nok)(code);
      }

      return start;

      function start(code) {
        if (code !== 60) return nok(code);
        take(code);
        return afterLessThan;
      }

      function afterLessThan(code) {
        if (code === 33) {
          take(code);
          return bang1;
        }
        if (!asciiAlpha(code)) return nok(code);
        tagName = String.fromCharCode(lowerAscii(code));
        take(code);
        return openName;
      }

      function bang1(code) {
        if (code !== 45) return nok(code);
        take(code);
        return bang2;
      }

      function bang2(code) {
        if (code !== 45) return nok(code);
        take(code);
        return commentBody;
      }

      function commentBody(code) {
        if (code === null) return nok(code);
        if (code === 45) {
          take(code);
          return commentDash1;
        }
        if (markdownLineEnding(code)) return nextLine(commentBody, code);
        take(code);
        return commentBody;
      }

      function commentDash1(code) {
        if (code === 45) {
          take(code);
          return commentDash2;
        }
        return commentBody(code);
      }

      function commentDash2(code) {
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        if (code === 45) {
          take(code);
          return commentDash2;
        }
        return commentBody(code);
      }

      function openName(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          tagName += String.fromCharCode(lowerAscii(code));
          take(code);
          return openName;
        }
        if (!LITERAL_TAG_NAMES.has(tagName)) return nok(code);
        if (code === 62 || code === 47 || markdownLineEndingOrSpace(code)) return openAttrs(code);
        return nok(code);
      }

      function openAttrs(code) {
        if (code === 34 || code === 39) {
          quote = code;
          take(code);
          return openQuoted;
        }
        if (code === 47) {
          take(code);
          return openSlash;
        }
        if (code === 62) {
          take(code);
          return body;
        }
        if (markdownLineEnding(code)) return nextLine(openAttrs, code);
        if (code === null || code === 60) return nok(code);
        take(code);
        return openAttrs;
      }

      function openQuoted(code) {
        if (code === quote) {
          take(code);
          quote = 0;
          return openAttrs;
        }
        if (markdownLineEnding(code)) return nextLine(openQuoted, code);
        if (code === null) return nok(code);
        take(code);
        return openQuoted;
      }

      function openSlash(code) {
        if (code === 62) return nok(code);
        return openAttrs(code);
      }

      function body(code) {
        if (code === null) return nok(code);
        if (code === 60) {
          take(code);
          return maybeSlash;
        }
        if (markdownLineEnding(code)) return nextLine(body, code);
        take(code);
        return body;
      }

      function maybeSlash(code) {
        if (code === 47) {
          take(code);
          closeName = '';
          return closeTag;
        }
        return body(code);
      }

      function closeTag(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          if (closeName.length < 16) closeName += String.fromCharCode(lowerAscii(code));
          take(code);
          return closeTag;
        }
        if (closeName === tagName) return closeSpace(code);
        return body(code);
      }

      function closeSpace(code) {
        if (markdownSpace(code)) {
          take(code);
          return closeSpace;
        }
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        return body(code);
      }
    },
  };
}

// Lookahead within the current paragraph window for a single inline HTML tag (`<a title="`">`,
// `</a>`) so quoted attribute backticks never look like inline-code openers.
function createInlineSingleTagLookahead(onEnd) {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      let quote = 0;
      let outerOpen = false;
      let probeOpen = false;

      function take(code) {
        if (!outerOpen) {
          effects.enter('deliveryProbeOuter');
          outerOpen = true;
        }
        if (!probeOpen) {
          effects.enter('deliveryProbe');
          probeOpen = true;
        }
        effects.consume(code);
      }

      function closeProbe() {
        if (probeOpen) {
          effects.exit('deliveryProbe');
          probeOpen = false;
        }
      }

      function closeAllProbes() {
        closeProbe();
        if (outerOpen) {
          effects.exit('deliveryProbeOuter');
          outerOpen = false;
        }
      }

      function nextLine(nextState, code) {
        closeProbe();
        return effects.check(plainContinuation, (nl) => {
          effects.enter('lineEnding');
          effects.consume(nl);
          effects.exit('lineEnding');
          return nextState;
        }, nok)(code);
      }

      return start;

      function start(code) {
        if (code !== 60) return nok(code);
        take(code);
        return afterOpen;
      }

      function afterOpen(code) {
        if (code === 47) {
          take(code);
          return closeFirstAlpha;
        }
        if (asciiAlpha(code)) {
          take(code);
          return tagName;
        }
        return nok(code);
      }

      function closeFirstAlpha(code) {
        if (!asciiAlpha(code)) return nok(code);
        take(code);
        return closeTagName;
      }

      function closeTagName(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          take(code);
          return closeTagName;
        }
        return closeSpace(code);
      }

      function closeSpace(code) {
        if (markdownSpace(code)) {
          take(code);
          return closeSpace;
        }
        if (markdownLineEnding(code)) return nextLine(closeSpace, code);
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        return nok(code);
      }

      function tagName(code) {
        if (asciiAlphanumeric(code) || code === 45) {
          take(code);
          return tagName;
        }
        if (code === 62 || code === 47 || markdownLineEndingOrSpace(code)) return attrs(code);
        return nok(code);
      }

      function attrs(code) {
        if (code === 34 || code === 39) {
          quote = code;
          take(code);
          return quoted;
        }
        if (code === 47) {
          take(code);
          return slash;
        }
        if (code === 62) {
          take(code);
          closeAllProbes();
          onEnd(self.now().offset);
          return ok;
        }
        if (markdownLineEnding(code)) return nextLine(attrs, code);
        if (code === null || code === 60) return nok(code);
        take(code);
        return attrs;
      }

      function quoted(code) {
        if (code === quote) {
          take(code);
          quote = 0;
          return attrs;
        }
        if (markdownLineEnding(code)) return nextLine(quoted, code);
        if (code === null) return nok(code);
        take(code);
        return quoted;
      }

      function slash(code) {
        if (code !== 62) return nok(code);
        take(code);
        closeProbe();
        onEnd(self.now().offset);
        return ok;
      }
    },
  };
}

function resolveContent(events) {
  subtokenize(events);
  return events;
}

// Shared paragraph/delivery scanner used both by `deliveryContent` and for same-line trailing
// prose immediately after `</deliver-assets> ...`.
function runContentScanner(self, effects, ok) {
  let contentOpen = false;
  let chunkOpen = false;
  let previousChunk;
  let protectedUntilOffset = -1;
  let unmatchedBacktickEnd = -1;
  let backtickIndex = null;
  let measuredEnd = -1;

  const inlineLiteralLookahead = createInlineLiteralLookahead((end) => { measuredEnd = end; });
  const inlineSingleTagLookahead = createInlineSingleTagLookahead((end) => { measuredEnd = end; });
  const newlineSpacesDeliveryLookahead = {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      return start;
      function start(code) {
        if (!markdownLineEnding(code)) return nok(code);
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return afterEol;
      }
      function afterEol(code) {
        if (self.parser.lazy[self.now().line]) {
          // Even on a lazy continuation line, `[ \t]*<deliver-assets>` on a single line is valid
          // if `deliveryBodyConstruct` succeeds from `<`.
        }
        return markdownSpace(code) ? factorySpace(effects, atCandidate, 'linePrefix')(code) : atCandidate(code);
      }
      function atCandidate(code) {
        if (code !== 60) return nok(code);
        return effects.check(deliveryBodyConstruct, ok, nok)(code);
      }
    },
  };

  function ensureContentOpen() {
    if (!contentOpen) {
      effects.enter('content');
      previousChunk = effects.enter('chunkContent', { contentType: 'content' });
      contentOpen = true;
      chunkOpen = true;
    } else if (!chunkOpen) {
      previousChunk.next = effects.enter('chunkContent', { contentType: 'content', previous: previousChunk });
      previousChunk = previousChunk.next;
      chunkOpen = true;
    }
  }

  function closeContent() {
    if (contentOpen) {
      if (chunkOpen) {
        effects.exit('chunkContent');
        chunkOpen = false;
      }
      effects.exit('content');
      contentOpen = false;
      previousChunk = undefined;
    }
  }

  function resetWindowCache() {
    protectedUntilOffset = -1;
    unmatchedBacktickEnd = -1;
    backtickIndex = null;
  }

  function finishAll(code) {
    closeContent();
    return ok(code);
  }

  function continueChunk(code) {
    effects.consume(code);
    if (chunkOpen) {
      effects.exit('chunkContent');
      chunkOpen = false;
    }
    return chunkInside;
  }

  function chunkInside(code) {
    if (code === null) return finishAll(code);

    const offset = self.now().offset;
    if (offset < protectedUntilOffset) {
      if (markdownLineEnding(code)) {
        return effects.check(plainContinuation, continueChunk, finishAll)(code);
      }
      ensureContentOpen();
      effects.consume(code);
      return chunkInside;
    }

    if (offset < unmatchedBacktickEnd) {
      ensureContentOpen();
      effects.consume(code);
      return chunkInside;
    }

    if (markdownLineEnding(code)) {
      return effects.check(
        newlineSpacesDeliveryLookahead,
        splitBeforeNewlineDelivery,
        effects.check(ordinaryContinuation, continueChunk, finishAll),
      )(code);
    }

    if (code === 92) {
      ensureContentOpen();
      effects.consume(code);
      return afterEscape;
    }

    if (code === 96) {
      ensureContentOpen();
      if (!backtickIndex) {
        const runs = [];
        return effects.check(createBacktickIndexer(runs), applyBacktickRuns(runs), applyBacktickRuns(runs))(code);
      }
      return handleBacktick(code);
    }

    if (code === 60) {
      measuredEnd = -1;
      return effects.check(inlineLiteralLookahead, onMeasuredProtected, tryInlineDelivery)(code);
    }

    ensureContentOpen();
    effects.consume(code);
    return chunkInside;
  }

  function afterEscape(code) {
    if (code !== null && asciiPunctuation(code)) {
      effects.consume(code);
      return chunkInside;
    }
    return chunkInside(code);
  }

  function applyBacktickRuns(runs) {
    return function onIndexed(code) {
      const byStart = new Map();
      const byWidth = new Map();
      for (const run of runs) {
        byStart.set(run.start, run);
        let list = byWidth.get(run.width);
        if (!list) {
          list = [];
          byWidth.set(run.width, list);
        }
        list.push(run);
      }
      backtickIndex = { byStart, byWidth, cursors: new Map() };
      return handleBacktick(code);
    };
  }

  function handleBacktick(code) {
    ensureContentOpen();
    const offset = self.now().offset;
    const run = backtickIndex?.byStart.get(offset);
    if (run) {
      const list = backtickIndex.byWidth.get(run.width) || [];
      let cursor = backtickIndex.cursors.get(run.width) ?? 0;
      while (cursor < list.length && list[cursor].start < run.end) cursor++;
      backtickIndex.cursors.set(run.width, cursor);
      if (cursor < list.length) {
        protectedUntilOffset = list[cursor].end;
        backtickIndex.cursors.set(run.width, cursor + 1);
      } else {
        unmatchedBacktickEnd = run.end;
      }
    }
    effects.consume(code);
    return chunkInside;
  }

  function onMeasuredProtected(code) {
    ensureContentOpen();
    protectedUntilOffset = measuredEnd;
    effects.consume(code);
    return chunkInside;
  }

  function tryInlineDelivery(code) {
    return effects.check(deliveryBodyConstruct, commitInlineDelivery, tryInlineHtmlTag)(code);
  }

  function splitBeforeNewlineDelivery(code) {
    closeContent();
    effects.enter('lineEnding');
    effects.consume(code);
    effects.exit('lineEnding');
    return afterSplitNewline;
  }

  function afterSplitNewline(code) {
    if (markdownSpace(code)) return factorySpace(effects, commitInlineDelivery, 'linePrefix')(code);
    return commitInlineDelivery(code);
  }

  function commitInlineDelivery(code) {
    closeContent();
    return effects.attempt(deliveryBodyConstruct, afterInlineDelivery, consumePlainLessThan)(code);
  }

  function afterInlineDelivery(code) {
    if (markdownSpace(code)) return factorySpace(effects, afterInlineDeliverySpace, 'lineSuffix')(code);
    return afterInlineDeliverySpace(code);
  }

  function afterInlineDeliverySpace(code) {
    if (code === null || markdownLineEnding(code)) return ok(code);
    resetWindowCache();
    return chunkInside(code);
  }

  function tryInlineHtmlTag(code) {
    measuredEnd = -1;
    return effects.check(inlineSingleTagLookahead, onMeasuredProtected, consumePlainLessThan)(code);
  }

  function consumePlainLessThan(code) {
    ensureContentOpen();
    effects.consume(code);
    return chunkInside;
  }

  return chunkInside;
}

const deliveryContent = {
  name: 'deliveryContent',
  resolve: resolveContent,
  tokenize(effects, ok, nok) {
    const self = this;
    if (self.interrupt) return nok;
    return runContentScanner(self, effects, ok);
  },
};

const deliveryFlow = {
  concrete: true,
  name: 'deliveryFlow',
  resolve: resolveContent,
  tokenize(effects, ok, nok) {
    const self = this;
    if (self.interrupt && self.parser._plainContinuation) return nok;
    return effects.attempt(deliveryBodyConstruct, afterDelivery, nok);

    function afterDelivery(code) {
      if (self.interrupt) return ok(code);
      if (markdownSpace(code)) return factorySpace(effects, afterSpace, 'lineSuffix')(code);
      return afterSpace(code);
    }

    function afterSpace(code) {
      if (code === null || markdownLineEnding(code)) return ok(code);
      // Same-line trailing prose follows `</deliver-assets>`: drop `concrete` and parse the
      // remainder of the line/paragraph with full Markdown inline & continuation rules.
      self.currentConstruct = deliveryContent;
      return runContentScanner(self, effects, ok)(code);
    }
  },
};

function resolveToHtmlFlow(events) {
  let index = events.length;
  while (index--) {
    if (events[index][0] === 'enter' && events[index][1].type === 'htmlFlow') break;
  }
  if (index > 1 && events[index - 2][1].type === 'linePrefix') {
    events[index][1].start = events[index - 2][1].start;
    events[index + 1][1].start = events[index - 2][1].start;
    events.splice(index - 2, 2);
  }
  return events;
}

// Adapter for CommonMark `htmlFlow` that:
// 1. Excludes `deliver-assets` and `media` from Type-7 HTML block blank-line swallowing so
//    malformed/orphan tags stay inert inline HTML without swallowing subsequent Markdown lines.
// 2. Protects closed `<!-- ... -->` and `<(pre|code|textarea|script|style)>...</...>` subregions
//    inside Type-6/7 HTML blocks (such as `<div><pre>...\n\n...</pre></div>`) across blank lines,
//    and treats closed standalone `<code>...</code>` blocks like raw Type-1 blocks.
const deliveryHtmlFlow = {
  concrete: true,
  name: 'deliveryHtmlFlow',
  resolveTo: resolveToHtmlFlow,
  tokenize(effects, ok, nok) {
    const self = this;
    let marker;
    let rawCloseName = '';
    let closingTag = false;
    let buffer = '';
    let index = 0;
    let markerB = null;
    let inOpeningTag = false;
    let tagQuote = 0;
    let nestedProtectedUntil = -1;

    const nestedLiteralLookahead = createFlowLiteralRegionLookahead((end) => {
      nestedProtectedUntil = end;
    });
    const standaloneCodeLookahead = createFlowLiteralRegionLookahead(() => {}, 'code');

    return start;

    function start(code) {
      if (code !== 60) return nok(code);
      // Probe closed standalone `<code>...</code>` before consuming `<` into htmlFlow.
      return effects.check(standaloneCodeLookahead, startClosedStandaloneCode, before)(code);
    }

    function startClosedStandaloneCode(code) {
      marker = 1;
      rawCloseName = 'code';
      effects.enter('htmlFlow');
      effects.enter('htmlFlowData');
      effects.consume(code);
      return self.interrupt ? ok : continuation;
    }

    function before(code) {
      effects.enter('htmlFlow');
      effects.enter('htmlFlowData');
      effects.consume(code);
      return open;
    }

    function open(code) {
      if (code === 33) {
        effects.consume(code);
        return declarationOpen;
      }
      if (code === 47) {
        effects.consume(code);
        closingTag = true;
        return tagCloseStart;
      }
      if (code === 63) {
        effects.consume(code);
        marker = 3;
        return self.interrupt ? ok : continuationDeclarationInside;
      }
      if (asciiAlpha(code)) {
        effects.consume(code);
        buffer = String.fromCharCode(code);
        return tagName;
      }
      return nok(code);
    }

    function declarationOpen(code) {
      if (code === 45) {
        effects.consume(code);
        marker = 2;
        return commentOpenInside;
      }
      if (code === 91) {
        effects.consume(code);
        marker = 5;
        index = 0;
        return cdataOpenInside;
      }
      if (asciiAlpha(code)) {
        effects.consume(code);
        marker = 4;
        return self.interrupt ? ok : continuationDeclarationInside;
      }
      return nok(code);
    }

    function commentOpenInside(code) {
      if (code === 45) {
        effects.consume(code);
        return self.interrupt ? ok : continuationDeclarationInside;
      }
      return nok(code);
    }

    function cdataOpenInside(code) {
      const value = 'CDATA[';
      if (code === value.charCodeAt(index++)) {
        effects.consume(code);
        if (index === value.length) return self.interrupt ? ok : continuation;
        return cdataOpenInside;
      }
      return nok(code);
    }

    function tagCloseStart(code) {
      if (asciiAlpha(code)) {
        effects.consume(code);
        buffer = String.fromCharCode(code);
        return tagName;
      }
      return nok(code);
    }

    function tagName(code) {
      if (code === null || code === 47 || code === 62 || markdownLineEndingOrSpace(code)) {
        const slash = code === 47;
        const name = buffer.toLowerCase();
        if (!slash && !closingTag && htmlRawNames.includes(name)) {
          marker = 1;
          rawCloseName = '';
          return self.interrupt ? ok(code) : continuation(code);
        }
        if (htmlBlockNames.includes(name)) {
          marker = 6;
          if (slash) {
            effects.consume(code);
            return basicSelfClosing;
          }
          inOpeningTag = true;
          tagQuote = 0;
          return self.interrupt ? ok(code) : continuation(code);
        }
        if (name === 'deliver-assets' || name === 'media') return nok(code);
        marker = 7;
        return self.interrupt && !self.parser.lazy[self.now().line]
          ? nok(code)
          : closingTag
            ? completeClosingTagAfter(code)
            : completeAttributeNameBefore(code);
      }
      if (code === 45 || asciiAlphanumeric(code)) {
        effects.consume(code);
        buffer += String.fromCharCode(code);
        return tagName;
      }
      return nok(code);
    }

    function basicSelfClosing(code) {
      if (code === 62) {
        effects.consume(code);
        return self.interrupt ? ok : continuation;
      }
      return nok(code);
    }

    function completeClosingTagAfter(code) {
      if (markdownSpace(code)) {
        effects.consume(code);
        return completeClosingTagAfter;
      }
      return completeEnd(code);
    }

    function completeAttributeNameBefore(code) {
      if (code === 47) {
        effects.consume(code);
        return completeEnd;
      }
      if (code === 58 || code === 95 || asciiAlpha(code)) {
        effects.consume(code);
        return completeAttributeName;
      }
      if (markdownSpace(code)) {
        effects.consume(code);
        return completeAttributeNameBefore;
      }
      return completeEnd(code);
    }

    function completeAttributeName(code) {
      if (code === 45 || code === 46 || code === 58 || code === 95 || asciiAlphanumeric(code)) {
        effects.consume(code);
        return completeAttributeName;
      }
      return completeAttributeNameAfter(code);
    }

    function completeAttributeNameAfter(code) {
      if (code === 61) {
        effects.consume(code);
        return completeAttributeValueBefore;
      }
      if (markdownSpace(code)) {
        effects.consume(code);
        return completeAttributeNameAfter;
      }
      return completeAttributeNameBefore(code);
    }

    function completeAttributeValueBefore(code) {
      if (code === null || code === 60 || code === 61 || code === 62 || code === 96) return nok(code);
      if (code === 34 || code === 39) {
        effects.consume(code);
        markerB = code;
        return completeAttributeValueQuoted;
      }
      if (markdownSpace(code)) {
        effects.consume(code);
        return completeAttributeValueBefore;
      }
      return completeAttributeValueUnquoted(code);
    }

    function completeAttributeValueQuoted(code) {
      if (code === markerB) {
        effects.consume(code);
        markerB = null;
        return completeAttributeValueQuotedAfter;
      }
      if (code === null || markdownLineEnding(code)) return nok(code);
      effects.consume(code);
      return completeAttributeValueQuoted;
    }

    function completeAttributeValueUnquoted(code) {
      if (
        code === null || code === 34 || code === 39 || code === 47 || code === 60
        || code === 61 || code === 62 || code === 96 || markdownLineEndingOrSpace(code)
      ) {
        return completeAttributeNameAfter(code);
      }
      effects.consume(code);
      return completeAttributeValueUnquoted;
    }

    function completeAttributeValueQuotedAfter(code) {
      if (code === 47 || code === 62 || markdownSpace(code)) return completeAttributeNameBefore(code);
      return nok(code);
    }

    function completeEnd(code) {
      if (code === 62) {
        effects.consume(code);
        return completeAfter;
      }
      return nok(code);
    }

    function completeAfter(code) {
      if (code === null || markdownLineEnding(code)) return continuation(code);
      if (markdownSpace(code)) {
        effects.consume(code);
        return completeAfter;
      }
      return nok(code);
    }

    function continuation(code) {
      if (code === 45 && marker === 2) {
        effects.consume(code);
        return continuationCommentInside;
      }
      if (code === 60 && marker === 1) {
        effects.consume(code);
        return continuationRawTagOpen;
      }
      if (code === 62 && marker === 4) {
        effects.consume(code);
        return continuationClose;
      }
      if (code === 63 && marker === 3) {
        effects.consume(code);
        return continuationDeclarationInside;
      }
      if (code === 93 && marker === 5) {
        effects.consume(code);
        return continuationCdataInside;
      }

      if ((marker === 6 || marker === 7) && self.now().offset >= nestedProtectedUntil) {
        if (inOpeningTag) {
          if (tagQuote) {
            if (code === tagQuote) tagQuote = 0;
          } else if (code === 34 || code === 39) {
            tagQuote = code;
          } else if (code === 62) {
            inOpeningTag = false;
          }
        } else if (code === 60) {
          return effects.check(nestedLiteralLookahead, consumeProtectedStart, enterOtherTag)(code);
        }
      }

      if (markdownLineEnding(code) && (marker === 6 || marker === 7) && self.now().offset >= nestedProtectedUntil) {
        effects.exit('htmlFlowData');
        return effects.check(blankLineBefore, continuationAfter, continuationStart)(code);
      }
      if (code === null || markdownLineEnding(code)) {
        effects.exit('htmlFlowData');
        return continuationStart(code);
      }
      effects.consume(code);
      return continuation;
    }

    function consumeProtectedStart(code) {
      effects.consume(code);
      return continuation;
    }

    function enterOtherTag(code) {
      inOpeningTag = true;
      tagQuote = 0;
      effects.consume(code);
      return continuation;
    }

    function continuationStart(code) {
      return effects.check(nonLazyContinuation, continuationStartNonLazy, continuationAfter)(code);
    }

    function continuationStartNonLazy(code) {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return continuationBefore;
    }

    function continuationBefore(code) {
      if (code === null || markdownLineEnding(code)) return continuationStart(code);
      effects.enter('htmlFlowData');
      return continuation(code);
    }

    function continuationCommentInside(code) {
      if (code === 45) {
        effects.consume(code);
        return continuationDeclarationInside;
      }
      return continuation(code);
    }

    function continuationRawTagOpen(code) {
      if (code === 47) {
        effects.consume(code);
        buffer = '';
        return continuationRawEndTag;
      }
      return continuation(code);
    }

    function continuationRawEndTag(code) {
      if (code === 62 || markdownSpace(code)) {
        const name = buffer.toLowerCase();
        const matches = rawCloseName ? name === rawCloseName : htmlRawNames.includes(name);
        if (matches) {
          if (code === 62) {
            effects.consume(code);
            return continuationClose;
          }
          effects.consume(code);
          return continuationRawEndSpace;
        }
        return continuation(code);
      }
      if (asciiAlpha(code) && buffer.length < 12) {
        effects.consume(code);
        buffer += String.fromCharCode(code);
        return continuationRawEndTag;
      }
      return continuation(code);
    }

    function continuationRawEndSpace(code) {
      if (markdownSpace(code)) {
        effects.consume(code);
        return continuationRawEndSpace;
      }
      if (code === 62) {
        effects.consume(code);
        return continuationClose;
      }
      return continuation(code);
    }

    function continuationCdataInside(code) {
      if (code === 93) {
        effects.consume(code);
        return continuationDeclarationInside;
      }
      return continuation(code);
    }

    function continuationDeclarationInside(code) {
      if (code === 62) {
        effects.consume(code);
        return continuationClose;
      }
      if (code === 45 && marker === 2) {
        effects.consume(code);
        return continuationDeclarationInside;
      }
      return continuation(code);
    }

    function continuationClose(code) {
      if (code === null || markdownLineEnding(code)) {
        effects.exit('htmlFlowData');
        return continuationAfter(code);
      }
      effects.consume(code);
      return continuationClose;
    }

    function continuationAfter(code) {
      effects.exit('htmlFlow');
      return ok(code);
    }
  },
};

function deliverySyntax() {
  return {
    disable: { null: ['htmlFlow'] },
    flow: {
      60: [deliveryFlow, deliveryHtmlFlow],
      null: { add: 'after', ...deliveryContent },
    },
  };
}

function deliveryFromMarkdown() {
  let mediaBuffer = '';
  return {
    enter: {
      delivery(token) {
        this.enter({ type: 'delivery', items: [] }, token);
      },
      deliveryMediaItem() {
        mediaBuffer = '';
      },
    },
    exit: {
      deliveryMediaChunk(token) {
        mediaBuffer += (mediaBuffer ? ' ' : '') + this.sliceSerialize(token);
      },
      deliveryMediaItem() {
        const current = this.stack[this.stack.length - 1];
        const item = parseMediaTag(mediaBuffer);
        if (current?.type === 'delivery' && item) current.items.push(item);
        mediaBuffer = '';
      },
      delivery(token) {
        this.exit(token);
      },
    },
  };
}

export default function remarkDelivery() {
  const data = this.data();
  const micromarkExtensions = data.micromarkExtensions || (data.micromarkExtensions = []);
  const fromMarkdownExtensions = data.fromMarkdownExtensions || (data.fromMarkdownExtensions = []);
  micromarkExtensions.push(deliverySyntax());
  fromMarkdownExtensions.push(deliveryFromMarkdown());
}
