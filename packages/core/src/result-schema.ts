import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";

// 노드의 result에 맵으로 적은 JSON Schema(2020-12). 적은 것이 맞는지, 결과가 거기 맞는지, 다른 노드가 읽는 자리가 있는지를 여기서만 본다.

export type ResultSchema = Record<string, unknown>;

export class SchemaError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 한 프로세스가 같은 스키마를 여러 번 본다 (검증, 캐시 확인, 결과 확인). */
const compiled = new Map<string, ValidateFunction>();

function compile(schema: ResultSchema): ValidateFunction {
  const key = JSON.stringify(schema);
  let validate = compiled.get(key);
  if (!validate) {
    // 모르는 키워드는 오류로 본다: 잘못 쓴 이름이 조용히 무시되면 확인하지 않는 결과가 된다. format은 표준대로 설명일 뿐이다.
    const ajv = new Ajv2020({ allErrors: true, verbose: true, strictSchema: true, strictTypes: false, strictTuples: false, validateFormats: false, logger: false });
    try {
      validate = ajv.compile(schema);
    } catch (e) {
      // 같은 말이 스키마의 갈래마다 되풀이된다.
      const said = [...new Set((e as Error).message.replace(/^(schema is invalid|strict mode): /, "").split(/, (?=data\/)/))];
      throw new SchemaError(said.join("; ").replaceAll("data/", ""));
    }
    compiled.set(key, validate);
  }
  return validate;
}

/** 적은 스키마에 잘못이 있으면 그 이유. */
export function schemaError(raw: unknown): string | undefined {
  if (!isObject(raw)) return "must be a JSON Schema (a map), or text that describes the JSON";
  try {
    compile(raw);
  } catch (e) {
    if (e instanceof SchemaError) return `is not a valid JSON Schema: ${e.message}`;
    throw e;
  }
}

/** 결과를 낼 쪽에 보이는 글. 캐시 키에도 들어간다. */
export const describeSchema = (schema: ResultSchema): string => `JSON that matches this JSON Schema: ${JSON.stringify(schema)}`;

const short = (v: unknown) => {
  const text = JSON.stringify(v);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
};
const kindOf = (v: unknown) => (Array.isArray(v) ? "a list" : isObject(v) ? "an object" : short(v));

/** /tools/0/name → tools[0].name */
function placeOf(pointer: string): string {
  const keys = pointer.split("/").slice(1).map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
  return keys.reduce((path, key) => (/^\d+$/.test(key) ? `${path}[${key}]` : path ? `${path}.${key}` : key), "") || "the result";
}

function sentence(e: ErrorObject): string {
  const place = placeOf(e.instancePath);
  switch (e.keyword) {
    case "required":
      return `${place}: ${e.params.missingProperty} is missing (it has ${Object.keys(e.data as object).join(", ") || "no fields"})`;
    case "additionalProperties":
      return `${place}: ${e.params.additionalProperty} is not one of its fields`;
    case "type":
      return `${place}: must be ${[e.params.type].flat().join(" or ")}, got ${kindOf(e.data)}`;
    case "enum":
      return `${place}: must be one of ${e.params.allowedValues.map((v: unknown) => JSON.stringify(v)).join(", ")}, got ${short(e.data)}`;
    case "const":
      return `${place}: must be ${JSON.stringify(e.params.allowedValue)}, got ${short(e.data)}`;
    default:
      return `${place}: ${e.message}`;
  }
}

/** 값이 스키마와 다른 곳들. */
export function schemaProblems(schema: ResultSchema, value: unknown): string[] {
  const validate = compile(schema);
  return validate(value) ? [] : [...new Set(validate.errors!.map(sentence))];
}

/** 이 자리의 스키마만 보고는 무엇이 올지 다 알 수 없다. */
const OPEN = ["$ref", "$dynamicRef", "allOf", "anyOf", "oneOf", "if", "not", "dependentSchemas", "patternProperties", "prefixItems"];

/**
 * 점 경로(each.path, when.path)로 이 스키마의 결과를 읽는 쪽이 맞는지. 맞지 않으면 이유. 다 알 수 없는 스키마는 넘어간다.
 * list면 그 자리에 늘 목록이 있어야 하고, values가 있으면 그 자리에 올 수 있는 값이어야 한다.
 */
export function pathProblem(schema: ResultSchema, path: string | undefined, want: { list?: true; values?: unknown[] }): string | undefined {
  let at: unknown = schema;
  const seen: string[] = [];
  const open = (s: unknown): s is boolean => !isObject(s) || OPEN.some((key) => key in s);
  for (const key of path ? path.split(".") : []) {
    if (open(at)) return undefined;
    const s = at as ResultSchema;
    const here = seen.join(".") || "it";
    if (isObject(s.properties) && Object.hasOwn(s.properties, key)) {
      const required = Array.isArray(s.required) && s.required.includes(key);
      if (want.list && !required) return `its result may lack ${[...seen, key].join(".")}; add ${key} to \`required\` in its schema`;
      at = s.properties[key];
    } else if (/^\d+$/.test(key) && s.items !== undefined) {
      at = s.items;
    } else if (isObject(s.additionalProperties)) {
      at = s.additionalProperties;
    } else {
      const names = isObject(s.properties) ? Object.keys(s.properties) : [];
      return `its result schema does not declare ${[...seen, key].join(".")}${names.length ? ` (${here} has ${names.join(", ")})` : ""}`;
    }
    seen.push(key);
  }
  if (open(at)) return undefined;
  const s = at as ResultSchema;
  const where = seen.join(".") || "its result";
  if (want.list) return s.type === "array" || (s.type === undefined && !("enum" in s || "const" in s)) ? undefined : `${where} is not declared as an array`;
  for (const value of want.values ?? []) {
    const wrong = schemaProblems(s, value)[0];
    if (wrong) return `${where} can never be ${short(value)} (${wrong.replace(/^the result: /, "")})`;
  }
}

/** required 없이 필드만 적은 객체. JSON Schema에서는 빠져도 맞는 결과가 되므로, 빠진 필드를 알아채지 못한다. */
export function looseFields(schema: unknown): string[] {
  if (!isObject(schema)) return [];
  const own = isObject(schema.properties) && schema.required === undefined ? Object.keys(schema.properties) : [];
  const inner = [...Object.values(isObject(schema.properties) ? schema.properties : {}), schema.items];
  return [...own, ...inner.flatMap(looseFields)];
}
