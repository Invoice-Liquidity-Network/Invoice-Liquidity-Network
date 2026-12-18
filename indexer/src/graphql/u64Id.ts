import { GraphQLError, GraphQLScalarType, Kind, type ValueNode } from 'graphql';

const MAX_U64 = 18446744073709551615n;

export function parseU64Id(value: unknown): bigint {
  if (typeof value === 'bigint') {
    if (value >= 0n && value <= MAX_U64) return value;
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    try {
      const parsed = BigInt(value);
      if (parsed >= 0n && parsed <= MAX_U64) return parsed;
    } catch {
      // Fall through to the GraphQL error below.
    }
  } else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }

  throw new GraphQLError(`U64ID must be an unsigned 64-bit integer decimal string: ${String(value)}`);
}

function parseLiteral(node: ValueNode): bigint {
  if (node.kind === Kind.STRING || node.kind === Kind.INT) {
    return parseU64Id(node.value);
  }
  throw new GraphQLError('U64ID must be provided as a decimal string or integer literal');
}

export const U64IDScalar = new GraphQLScalarType({
  name: 'U64ID',
  description:
    'An exact unsigned 64-bit invoice identifier serialized as a decimal string. Integer literals remain accepted for backward compatibility.',
  serialize(value) {
    return parseU64Id(value).toString();
  },
  parseValue(value) {
    return parseU64Id(value).toString();
  },
  parseLiteral,
});
