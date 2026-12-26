// The service in triage/ runs the same checks on the same files in triage/tests/test_contract.py.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CardSchema, DatesAndPapersSchema, TenderAnswerSchema } from '../../src/tender/card.ts';
import { loadCompany } from '../../src/triage/company.ts';
import { CardRequestSchema, DatesAndPapersRequestSchema, FailureSchema, QuestionRequestSchema } from '../../src/triage/contract.ts';

const FOLDER = 'triage/contract';
const MESSAGES: Record<string, z.ZodType> = {
  CardRequest: CardRequestSchema, Card: CardSchema, QuestionRequest: QuestionRequestSchema, Answer: TenderAnswerSchema,
  DatesAndPapersRequest: DatesAndPapersRequestSchema, DatesAndPapers: DatesAndPapersSchema, Failure: FailureSchema,
};

interface JsonSchema {
  $ref?: string;
  $defs?: Record<string, JsonSchema>;
  type?: string | string[];
  enum?: string[];
  anyOf?: JsonSchema[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
}
const file = JSON.parse(readFileSync(`${FOLDER}/schema.json`, 'utf8')) as JsonSchema;

/** Names, types and what may be null, without the notes and limits that the two languages write in different ways. */
function shape(schema: JsonSchema, defs: Record<string, JsonSchema>): unknown {
  if (schema.$ref) return shape(defs[schema.$ref.split('/').at(-1)!]!, defs);
  if (schema.anyOf) return schema.anyOf.map((s) => shape(s, defs)).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  if (schema.enum) return { enum: [...schema.enum].sort() };
  if (schema.items) return { list: shape(schema.items, defs) };
  if (!schema.properties) return Array.isArray(schema.type) ? [...schema.type].sort() : schema.type;
  const names = Object.keys(schema.properties).sort();
  return {
    closed: schema.additionalProperties === false,
    required: [...(schema.required ?? [])].sort(),
    properties: Object.fromEntries(names.map((name) => [name, shape(schema.properties![name]!, defs)])),
  };
}

describe('the messages between the agent and the triage service', () => {
  it.each(Object.keys(MESSAGES))('%s has the shape that the service writes', (name) => {
    const ours = z.toJSONSchema(MESSAGES[name]!) as JsonSchema;
    expect(shape(ours, ours.$defs ?? {})).toEqual(shape(file.$defs![name]!, file.$defs!));
  });

  it.each(readdirSync(`${FOLDER}/examples`))('reads the example %s and changes nothing', (example) => {
    const value: unknown = JSON.parse(readFileSync(`${FOLDER}/examples/${example}`, 'utf8'));
    expect(MESSAGES[example.split('.')[0]!]!.parse(value)).toEqual(value);
  });
});

describe('the facts of a company', () => {
  it.each(readdirSync('companies'))('reads companies/%s, which is made up and named after its id', (name) => {
    expect(readdirSync('companies')).toEqual(['example.json']);
    expect(`${loadCompany(`companies/${name}`).id}.json`).toBe(name);
  });

  it('names the file that is wrong', () => {
    expect(() => loadCompany('package.json')).toThrow('Cannot use company package.json');
  });
});
