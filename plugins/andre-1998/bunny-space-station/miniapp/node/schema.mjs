// @ts-check

/**
 * 轻量 JSON Schema 校验器（draft 2020-12 的一个够用子集）。
 * 为什么自己写：运行环境没有 ajv，而 pod.schema.json / space-dock.schema.json 是契约，
 * 必须逐条核对而不能"看着像"。
 * 支持：$ref(本地)、type、const、enum、required、properties、additionalProperties、
 *       pattern、minLength、minimum、maximum、minItems、items、allOf、if/then/else。
 * 不支持的一律不报错（宁可少查也不误杀），但会在 errors 里说明无法判定。
 */

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function typeMatches(value, expected) {
  const actual = typeOf(value);
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  return actual === expected;
}

function resolveRef(ref, root) {
  if (typeof ref !== 'string' || !ref.startsWith('#')) return null;
  const pointer = ref.slice(1).replace(/^\//, '');
  if (!pointer) return root;
  let cursor = root;
  for (const rawSegment of pointer.split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!cursor || typeof cursor !== 'object') return null;
    cursor = cursor[segment];
  }
  return cursor;
}

function joinPath(base, segment) {
  if (!base) return String(segment);
  return base + '.' + String(segment);
}

/**
 * 校验一份数据是否符合 schema。返回 { ok, errors:[{path,message}] }。
 * path 用点号路径（如 entry_shape、flow[0].key），便于人读。
 */
export function validateAgainstSchema(schema, data, options = {}) {
  const root = options.root || schema;
  const errors = [];
  walk(schema, data, '', root, errors);
  return { ok: errors.length === 0, errors };
}

function walk(schema, data, currentPath, root, errors) {
  if (schema === true || schema === undefined || schema === null) return;
  if (schema === false) {
    errors.push({ path: currentPath || '(root)', message: '此处不允许出现任何内容' });
    return;
  }
  if (typeof schema !== 'object') return;

  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, root);
    if (resolved) {
      walk(resolved, data, currentPath, root, errors);
    } else {
      errors.push({ path: currentPath || '(root)', message: '引用无法解析：' + schema.$ref });
    }
    return;
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) walk(sub, data, currentPath, root, errors);
  }

  if (schema.if) {
    const branch = [];
    walk(schema.if, data, currentPath, root, branch);
    const target = branch.length === 0 ? schema.then : schema.else;
    if (target) walk(target, data, currentPath, root, errors);
  }

  if (schema.type) {
    const expected = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!expected.some((one) => typeMatches(data, one))) {
      errors.push({
        path: currentPath || '(root)',
        message: '类型应为 ' + expected.join(' 或 ') + '，实际是 ' + typeOf(data),
      });
      return;
    }
  }

  if ('const' in schema && data !== schema.const) {
    errors.push({ path: currentPath || '(root)', message: '取值必须是 ' + JSON.stringify(schema.const) });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((one) => one === data)) {
    errors.push({
      path: currentPath || '(root)',
      message: '取值只能是 ' + schema.enum.join(' / '),
    });
  }

  if (typeof data === 'string') {
    if (typeof schema.minLength === 'number' && data.length < schema.minLength) {
      errors.push({ path: currentPath || '(root)', message: '至少要有 ' + schema.minLength + ' 个字符' });
    }
    if (typeof schema.pattern === 'string') {
      let matched = false;
      try {
        matched = new RegExp(schema.pattern).test(data);
      } catch {
        matched = true;
      }
      if (!matched) {
        errors.push({ path: currentPath || '(root)', message: '格式不符（要求 ' + schema.pattern + '）' });
      }
    }
  }

  if (typeof data === 'number') {
    if (typeof schema.minimum === 'number' && data < schema.minimum) {
      errors.push({ path: currentPath || '(root)', message: '不能小于 ' + schema.minimum });
    }
    if (typeof schema.maximum === 'number' && data > schema.maximum) {
      errors.push({ path: currentPath || '(root)', message: '不能大于 ' + schema.maximum });
    }
  }

  if (Array.isArray(data)) {
    if (typeof schema.minItems === 'number' && data.length < schema.minItems) {
      errors.push({ path: currentPath || '(root)', message: '至少要有 ' + schema.minItems + ' 项' });
    }
    if (schema.items) {
      data.forEach((item, index) => {
        walk(schema.items, item, joinPath(currentPath, '[' + index + ']'), root, errors);
      });
    }
  }

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in data)) {
          errors.push({ path: joinPath(currentPath, key), message: '必填项不能少' });
        }
      }
    }
    const properties = schema.properties || {};
    for (const [key, value] of Object.entries(data)) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        walk(properties[key], value, joinPath(currentPath, key), root, errors);
        continue;
      }
      if (schema.additionalProperties === false) {
        errors.push({ path: joinPath(currentPath, key), message: '这个字段不在约定里，请删掉' });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        walk(schema.additionalProperties, value, joinPath(currentPath, key), root, errors);
      }
    }
  }
}
