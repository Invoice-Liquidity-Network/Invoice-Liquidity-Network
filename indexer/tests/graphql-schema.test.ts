import { describe, expect, it } from 'vitest';
import { printSchema, buildSchema } from 'graphql';
import { typeDefs as yogaTypeDefs } from '../src/graphql';
import { typeDefs as modularTypeDefs } from '../src/graphql/schema';
import { U64IDScalar } from '../src/graphql/u64Id';

function normalizeSchema(sdl: string): string {
  const schema = buildSchema(sdl);
  return printSchema(schema);
}

describe('GraphQL schema snapshot', () => {
  it('serializes and parses u64 invoice identifiers exactly', () => {
    const large = '9007199254740993';
    expect(U64IDScalar.serialize(large)).toBe(large);
    expect(U64IDScalar.parseValue(large)).toBe(large);
    expect(U64IDScalar.serialize(1)).toBe('1');
  });
  it('monolithic schema (graphql.ts) should match snapshot', () => {
    const sdl = normalizeSchema(yogaTypeDefs);
    expect(sdl).toMatchSnapshot();
  });

  it('modular schema (graphql/schema.ts) should match snapshot', () => {
    const sdl = normalizeSchema(modularTypeDefs);
    expect(sdl).toMatchSnapshot();
  });
});
