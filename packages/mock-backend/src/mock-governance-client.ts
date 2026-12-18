import type {
  CreateProposalPayload,
  GovernanceClient,
  Proposal,
  ProposalStatus,
  ProtocolParameters,
  VoteChoice,
} from './types.js';

import { SEED_PROPOSALS, SEED_PROTOCOL_PARAMS } from './seed.js';

function fakeTxHash(): string {
  return Array.from({ length: 32 }, () =>
    Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0')
  ).join('');
}

function delay(ms = 80): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertValidVotingPower(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer, got ${value}`);
  }
}

/**
 * In-memory implementation of {@link GovernanceClient}.
 *
 * Voting state and proposals are kept in JS Maps. All mutating operations
 * (castVote, executeProposal, createProposal) update in-memory state so the
 * frontend can see real-time changes within a session without a live contract.
 */
export class MockGovernanceClient implements GovernanceClient {
  private readonly proposals: Map<number, Proposal>;
  /** Votes keyed by proposal, then by signer address. */
  private readonly userVotes: Map<number, Map<string, VoteChoice>>;
  private readonly protocolParams: ProtocolParameters;
  /** Fallback voting power for addresses without an entry in votingPowerByAddress. */
  private readonly votingPower: number;
  /** Per-address voting power. A zero entry is a real balance, not a missing one. */
  private readonly votingPowerByAddress: Map<string, number>;

  constructor(options?: {
    proposals?: Proposal[];
    protocolParams?: ProtocolParameters;
    /**
     * Default ILN voting power for addresses not listed in
     * `votingPowerByAddress` (default 1,250). Must be a non-negative integer.
     */
    votingPower?: number;
    /** Voting power per address. Must be non-negative integers. */
    votingPowerByAddress?: Map<string, number>;
  }) {
    const seed = options?.proposals ?? SEED_PROPOSALS;
    this.proposals = new Map(seed.map((p) => [p.id, { ...p }]));
    this.userVotes = new Map();
    this.protocolParams = options?.protocolParams
      ? { ...options.protocolParams }
      : { ...SEED_PROTOCOL_PARAMS };
    this.votingPower = options?.votingPower ?? 1_250;
    assertValidVotingPower(this.votingPower, 'votingPower');
    this.votingPowerByAddress = new Map();
    for (const [address, power] of options?.votingPowerByAddress ?? []) {
      assertValidVotingPower(power, `voting power for ${address}`);
      this.votingPowerByAddress.set(address, power);
    }
  }

  // ─── Reads ──────────────────────────────────────────────────────────────────

  /**
   * `signerAddress` selects whose `userVote` is reported. Without it,
   * `userVote` is left undefined so one voter's choice is never shown to another.
   */
  async fetchProposals(signerAddress?: string): Promise<Proposal[]> {
    await delay(80);
    return [...this.proposals.values()].map((p) => ({
      ...p,
      userVote: this.userVoteFor(p.id, signerAddress),
    }));
  }

  async fetchProposal(id: number, signerAddress?: string): Promise<Proposal | null> {
    await delay(60);
    const proposal = this.proposals.get(id);
    if (!proposal) return null;
    return { ...proposal, userVote: this.userVoteFor(id, signerAddress) };
  }

  async getVotingPower(address: string): Promise<number> {
    await delay(60);
    return this.resolveVotingPower(address);
  }

  async fetchProtocolParameters(): Promise<ProtocolParameters> {
    await delay(80);
    return { ...this.protocolParams };
  }

  // ─── Internal helpers ───────────────────────────────────────────────────────

  private resolveVotingPower(address: string): number {
    return this.votingPowerByAddress.has(address)
      ? (this.votingPowerByAddress.get(address) as number)
      : this.votingPower;
  }

  private userVoteFor(proposalId: number, signerAddress?: string): VoteChoice | undefined {
    if (signerAddress === undefined) return undefined;
    return this.userVotes.get(proposalId)?.get(signerAddress);
  }

  // ─── Writes ─────────────────────────────────────────────────────────────────

  async castVote(proposalId: number, choice: VoteChoice, signerAddress: string): Promise<string> {
    await delay(200);

    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`Proposal ${proposalId} not found`);
    }
    if (proposal.status !== 'Active') {
      throw new Error(`Proposal ${proposalId} is not active (status: ${proposal.status})`);
    }
    const votes = this.userVotes.get(proposalId) ?? new Map<string, VoteChoice>();
    if (votes.has(signerAddress)) {
      throw new Error(`Already voted on proposal ${proposalId}`);
    }

    // Weight comes from the signer's own resolved voting power.
    const weight = this.resolveVotingPower(signerAddress);
    if (choice === 'For') proposal.votesFor += weight;
    else if (choice === 'Against') proposal.votesAgainst += weight;
    else proposal.votesAbstain += weight;

    this.proposals.set(proposalId, proposal);
    votes.set(signerAddress, choice);
    this.userVotes.set(proposalId, votes);

    return fakeTxHash();
  }

  async executeProposal(proposalId: number, _signerAddress: string): Promise<string> {
    await delay(200);

    const proposal = this.proposals.get(proposalId);
    if (!proposal) {
      throw new Error(`Proposal ${proposalId} not found`);
    }
    if (proposal.status !== 'Passed') {
      throw new Error(`Proposal ${proposalId} cannot be executed (status: ${proposal.status})`);
    }

    proposal.status = 'Executed' as ProposalStatus;
    this.proposals.set(proposalId, proposal);
    return fakeTxHash();
  }

  async createProposal(
    payload: CreateProposalPayload,
    signerAddress: string
  ): Promise<{ txHash: string; proposalId: number }> {
    await delay(300);

    const nowSec = Math.floor(Date.now() / 1000);
    const newId = Math.max(...this.proposals.keys(), 0) + 1;

    const newProposal: Proposal = {
      id: newId,
      title: payload.title,
      description: payload.description,
      type: payload.type,
      status: 'Active',
      proposer: signerAddress,
      createdAt: nowSec,
      votingStartsAt: nowSec,
      votingEndsAt: nowSec + 7 * 86_400,
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      quorumRequired: 100_000,
      parameterChanges: payload.parameterChanges,
    };

    this.proposals.set(newId, newProposal);
    return { txHash: fakeTxHash(), proposalId: newId };
  }
}
