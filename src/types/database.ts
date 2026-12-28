// RadaStudentów24 — Database types
// Generated from schema, manually maintained until we set up Supabase CLI codegen

export type Role = 'admin' | 'chair' | 'member' | 'auditor' | 'secretary' | 'election_committee';
export type SessionType = 'regular' | 'extraordinary';
export type SessionMode = 'in_person' | 'remote' | 'hybrid';
export type SessionStatus = 'draft' | 'scheduled' | 'in_progress' | 'closed' | 'protocol_pending' | 'archived' | 'cancelled';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'excused' | 'left_early';
export type AttendanceMode = 'self' | 'chair';
export type AgendaItemType = 'procedural' | 'discussion' | 'resolution' | 'election' | 'information' | 'opinion';
export type AgendaItemStatus = 'pending' | 'in_progress' | 'completed' | 'postponed';
export type AgendaApprovalStatus = 'pending' | 'approved' | 'rejected';
export type VoteType = 'open' | 'secret';
export type VoteKind = 'motion' | 'election' | 'opinion';
export type VoteThreshold = 'simple_majority' | 'absolute_majority' | 'two_thirds';
export type VoteStatus = 'pending' | 'open' | 'closed' | 'cancelled';
/** 'tie' = simple-majority tie, waiting for the chair's casting vote (migration 033). */
export type VoteResult = 'passed' | 'rejected' | 'no_quorum' | 'tie';
export type BallotChoice = 'for' | 'against' | 'abstain';
export type ResolutionStatus = 'draft' | 'adopted' | 'published' | 'revoked';
export type ProtocolStatus = 'draft' | 'review' | 'approved' | 'published';
export type FloorRequestKind = 'speak' | 'ad_vocem' | 'formal';
export type FormalMotionType = 'break' | 'extend_time' | 'close_list' | 'reconsider' | 'other';
export type FloorRequestStatus = 'waiting' | 'speaking' | 'done' | 'withdrawn' | 'rejected';

export type OrgModule = 'sessions' | 'resolutions' | 'audit';
/** Parts of the public portal an admin may switch on (migration 059). */
export type PortalSection = 'sittings' | 'members' | 'protocols' | 'petitions';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  accent_color: string | null;
  enabled_modules: OrgModule[];
  portal_sections: PortalSection[];
  created_at: string;
}

export interface Organ {
  id: string;
  org_id: string;
  name: string;
  short_name: string;
  total_seats: number;
  quorum_type: 'majority' | 'two_thirds' | 'custom';
  quorum_value: number | null;
  resolution_prefix: string;
  resolution_pattern: string;
  created_at: string;
}

export interface Term {
  id: string;
  organ_id: string;
  label: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  resolution_counter: number;
  /** Set when the term ends; until then the organ's number counts. */
  total_seats: number | null;
  created_at: string;
}

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  avatar_url: string | null;
  created_at: string;
}

export interface Mandate {
  id: string;
  term_id: string;
  profile_id: string;
  role: Role;
  label: string | null;
  is_active: boolean;
  granted_at: string;
  revoked_at: string | null;
  // Joined
  profile?: Profile;
}

export interface Invitation {
  id: string;
  term_id: string;
  email: string;
  full_name: string | null;
  role: Role;
  label: string | null;
  invited_by: string | null;
  created_at: string;
  accepted_at: string | null;
}

export interface Session {
  id: string;
  organ_id: string;
  term_id: string;
  title: string;
  session_type: SessionType;
  mode: SessionMode;
  scheduled_at: string;
  location: string | null;
  opened_at: string | null;
  closed_at: string | null;
  on_break_until: string | null;
  /** 'circular' = głosowanie obiegowe (migration 025). */
  kind?: 'sitting' | 'circular';
  /** Per-turn speaking limit; null = no limit (migration 020). */
  speech_limit_seconds?: number | null;
  /** Trial sitting: its number of seats (migration 054); null = a real one. */
  trial_seats?: number | null;
  attendance_mode: AttendanceMode;
  stream_url: string | null;
  status: SessionStatus;
  /** Why it was called off (migration 063); the council's eyes only. */
  cancel_reason?: string | null;
  chaired_by: string | null;
  protocol_by: string | null;
  created_by: string | null;
  created_at: string;
  // Joined
  organ?: Organ;
  term?: Term;
  chair_profile?: Profile;
}

export interface Attendance {
  id: string;
  session_id: string;
  mandate_id: string;
  status: AttendanceStatus;
  checked_in_at: string | null;
  checked_out_at: string | null;
  // Joined
  mandate?: Mandate & { profile?: Profile };
}

export interface AgendaItem {
  id: string;
  session_id: string;
  position: number;
  title: string;
  item_type: AgendaItemType;
  /** Announced open/secret for resolution & opinion items; null = chosen when opening. */
  vote_type?: VoteType | null;
  /** The exact question put to the vote (migration 042). */
  vote_question?: string | null;
  description: string | null;
  status: AgendaItemStatus;
  /** Komisja Rewizyjna approval (migration 048): councillors see approved items only. */
  approval_status: AgendaApprovalStatus;
  approval_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  // Joined
  votes?: Vote[];
  attachments?: AgendaAttachment[];
}

export interface AgendaAttachment {
  id: string;
  agenda_item_id: string;
  file_name: string;
  file_url: string;
  file_type: string | null;
  file_size: number | null;
  uploaded_by: string | null;
  created_at: string;
}

/** Komisja Skrutacyjna of one sitting (migration 044), entered by email. */
export interface SessionScrutineer {
  id: string;
  session_id: string;
  email: string;
  full_name: string | null;
  /** Linked once an account exists for the email. */
  profile_id: string | null;
  created_at: string;
}

/** Who wins an election (migration 057): most votes, or more than half of the ballots as well. */
export type ElectionRule = 'plurality' | 'absolute';

export interface Vote {
  id: string;
  agenda_item_id: string | null;
  session_id: string;
  title: string;
  vote_type: VoteType;
  vote_kind: VoteKind;
  seats: number;
  election_rule?: ElectionRule;
  threshold: VoteThreshold;
  status: VoteStatus;
  opened_at: string | null;
  closed_at: string | null;
  votes_for: number;
  votes_against: number;
  votes_abstain: number;
  total_eligible: number;
  secret_cast_count: number;
  result: VoteResult | null;
  /** Chair's casting vote on a tie. */
  deciding_vote?: 'for' | 'against' | null;
  deciding_by?: string | null;
  /** Set when the KR announced the result (migration 039); null = ended, waiting for the KR. */
  /** Question members answered, copied from the agenda item at opening (migration 042). */
  question?: string | null;
  results_announced_at?: string | null;
  announced_by?: string | null;
  created_at: string;
  // Joined
  ballots?: Ballot[];
  /** Procedural vote on a formal motion (migration 018). */
  floor_request_id?: string | null;
  /** A planned circular vote opens by itself at this time (migration 069). */
  opens_at?: string | null;
  /** False: an adopted vote makes no draft resolution by itself. */
  makes_resolution?: boolean;
  /** Taken on the printed set and entered by the chair (migration 070). */
  on_paper?: boolean;
  /** Vote on an amendment to the item's draft (migration 066). */
  amendment_id?: string | null;
  /** Deadline of a circular vote (migration 025). */
  closes_at?: string | null;
}

export interface Ballot {
  id: string;
  vote_id: string;
  mandate_id: string | null;
  choice: BallotChoice;
  cast_at: string;
  // Joined
  mandate?: Mandate & { profile?: Profile };
}

export interface VoteCandidate {
  id: string;
  vote_id: string;
  name: string;
  mandate_id: string | null;
  position: number;
  created_at: string;
}

/** Per-candidate tally result (computed after close). */
export interface ElectionResult {
  candidate: VoteCandidate;
  count: number;
  elected: boolean;
}

export interface FloorRequest {
  id: string;
  session_id: string;
  mandate_id: string;
  kind: FloorRequestKind;
  formal_type: FormalMotionType | null;
  minutes: number | null;
  note: string | null;
  status: FloorRequestStatus;
  created_at: string;
  called_at: string | null;
  ended_at: string | null;
  // Joined
  mandate?: Mandate & { profile?: Profile };
  /** Extra speaking time granted to this turn (migration 020). */
  extra_seconds?: number;
}

export interface Resolution {
  id: string;
  vote_id: string | null;
  session_id: string;
  term_id: string;
  org_id: string | null;
  number: number;
  signature: string;
  title: string;
  body: string;
  legal_basis: string | null;
  title_en: string | null;
  body_en: string | null;
  legal_basis_en: string | null;
  status: ResolutionStatus;
  signed_by: string | null;
  signed_at: string | null;
  pdf_url: string | null;
  created_at: string;
}

export interface Protocol {
  id: string;
  session_id: string;
  status: ProtocolStatus;
  generated_at: string | null;
  body: string | null;
  signed_by: string | null;
  signed_at: string | null;
  pdf_url: string | null;
  approved_at: string | null;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  org_id: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  created_at: string;
  // Joined
  actor?: Profile;
}

// Quorum calculation result
export interface QuorumInfo {
  total_seats: number;
  present: number;
  required: number;
  has_quorum: boolean;
}

export type RsvpStatus = 'yes' | 'no';
export interface SessionRsvp {
  session_id: string;
  mandate_id: string;
  status: RsvpStatus;
  note: string | null;
  updated_at: string;
}
