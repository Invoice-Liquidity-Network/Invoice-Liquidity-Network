export const typeDefs = `#graphql
  """Exact unsigned 64-bit invoice identifier, serialized as a decimal string."""
  scalar U64ID

  type Invoice {
    id: U64ID!
    freelancer: String!
    payer: String!
    amount: String!
    dueDate: Int!
    discountRate: Int!
    status: InvoiceStatus!
    funder: String
    fundedAt: Int
    createdAt: Int!
    updatedAt: Int!
  }

  enum InvoiceStatus {
    Pending
    PartiallyFunded
    Funded
    Paid
    Defaulted
    Appealed
    Disputed
    Expired
    Cancelled
  }

  enum ILNEventType {
    submitted
    funded
    paid
    defaulted
  }

  type ILNEvent {
    eventId: String!
    eventType: ILNEventType!
    invoiceId: U64ID!
    ledger: Int!
    ledgerClosedAt: String!
    createdAt: Int!
  }

  type InvoicePage {
    invoices: [Invoice!]!
    hasMore: Boolean!
    nextCursor: String
  }

  type ProtocolStats {
    totalInvoices: Int!
    totalVolume: String!
    totalYield: String!
    defaultRate: Float!
  }

  type Query {
    invoice(id: U64ID!): Invoice
    invoices(
      status: InvoiceStatus
      freelancer: String
      payer: String
      funder: String
      limit: Int
      cursor: String
    ): InvoicePage!
    stats: ProtocolStats!
  }

  type Subscription {
    invoiceUpdated(
      id: U64ID
      status: InvoiceStatus
      freelancer: String
      payer: String
      funder: String
    ): Invoice!

    eventStream(
      invoiceId: U64ID
      eventType: ILNEventType
    ): ILNEvent!
  }
`;
