import {
  clearSession,
  getAccessToken,
  getRefreshToken,
  saveSession,
  type AuthSession,
  type SessionUser
} from './auth';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api';

type ApiErrorBody = {
  success: false;
  error: {
    code: string;
    message: string;
    details: string[];
  };
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const contentType = response.headers.get('content-type') ?? '';
  const body = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const errorBody = body as ApiErrorBody | null;
    throw new ApiError(
      errorBody?.error?.message ?? 'Ошибка запроса',
      response.status,
      errorBody?.error?.code
    );
  }

  return body as T;
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * Exchanges the stored refresh token for a new token pair.
 * Concurrent callers share one request: the API rotates refresh tokens,
 * so a second parallel refresh with the same token would be rejected.
 */
async function refreshSession(): Promise<boolean> {
  const refreshToken = getRefreshToken();

  if (!refreshToken) {
    return false;
  }

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const response = await fetch(`${API_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken })
        });

        if (!response.ok) {
          return false;
        }

        saveSession((await response.json()) as AuthSession);
        return true;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }

  return refreshInFlight;
}

function sendRequest(path: string, init: RequestInit) {
  const token = getAccessToken();
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;

  if (!isFormData) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(`${API_URL}${path}`, {
    ...init,
    headers
  });
}

export async function apiRequest<T>(path: string, init: RequestInit = {}) {
  let response = await sendRequest(path, init);

  if (response.status === 401 && !path.startsWith('/auth/')) {
    if (await refreshSession()) {
      response = await sendRequest(path, init);
    } else {
      clearSession();

      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.replace('/login');
      }
    }
  }

  return parseResponse<T>(response);
}

export async function login(email: string, password: string) {
  const response = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email, password })
  });
  const session = await parseResponse<AuthSession>(response);
  saveSession(session);
  return session;
}

export async function logout() {
  const refreshToken = getRefreshToken();

  try {
    await apiRequest('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken })
    });
  } finally {
    clearSession();
  }
}

export async function fetchMe() {
  // Not routed through apiRequest's /auth/ exclusion: an expired access token
  // here must trigger a refresh instead of dropping the session.
  let response = await sendRequest('/auth/me', {});

  if (response.status === 401 && (await refreshSession())) {
    response = await sendRequest('/auth/me', {});
  }

  return parseResponse<{ user: SessionUser }>(response);
}

export type UserRow = {
  id: string;
  fullName: string;
  email: string;
  phone?: string | null;
  status: string;
  isActive: boolean;
  lastLoginAt?: string | null;
  lastLogoutAt?: string | null;
  role: {
    code: string;
    name: string;
  };
};

export async function fetchUsers() {
  return apiRequest<UserRow[]>('/users');
}

export type ClientContact = {
  id: string;
  contactType: 'phone' | 'email' | 'telegram' | 'max' | 'whatsapp' | 'other';
  value: string;
  isPrimary: boolean;
  comment?: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type ClientUserSummary = {
  id: string;
  fullName: string;
  email: string;
};

export type ClientRow = {
  id: string;
  type: 'individual' | 'company';
  status: 'active' | 'inactive' | 'archived';
  name: string;
  inn?: string | null;
  kpp?: string | null;
  ogrn?: string | null;
  legalAddress?: string | null;
  actualAddress?: string | null;
  city?: string | null;
  source?: string | null;
  comment?: string | null;
  responsibleUser?: ClientUserSummary | null;
  contacts: ClientContact[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
};

export type ClientComment = {
  id: string;
  clientId: string;
  text: string;
  createdAt: string;
  user?: ClientUserSummary | null;
};

export type ClientFile = {
  id: string;
  clientId: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  storagePath: string;
  comment?: string | null;
  createdAt: string;
  uploadedBy?: ClientUserSummary | null;
};

export type ClientHistoryItem = {
  id: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValueJson?: unknown;
  newValueJson?: unknown;
  createdAt: string;
  user?: ClientUserSummary | null;
};

export type ClientDetail = ClientRow & {
  comments: ClientComment[];
  files: ClientFile[];
};

export type ClientFilters = {
  search?: string;
  type?: string;
  status?: string;
  source?: string;
  city?: string;
  responsibleUserId?: string;
};

export type ClientPayload = {
  type: 'individual' | 'company';
  status?: 'active' | 'inactive' | 'archived';
  name: string;
  inn?: string;
  kpp?: string;
  ogrn?: string;
  legalAddress?: string;
  actualAddress?: string;
  city?: string;
  source?: string;
  responsibleUserId?: string;
  comment?: string;
  contacts?: Array<{
    contactType: ClientContact['contactType'];
    value: string;
    isPrimary?: boolean;
    comment?: string;
  }>;
};

function toQueryString(filters: Record<string, string | boolean | undefined>) {
  const params = new URLSearchParams();

  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== '') {
      params.set(key, String(value));
    }
  });

  const query = params.toString();
  return query ? `?${query}` : '';
}

export async function fetchClients(filters: ClientFilters = {}) {
  return apiRequest<ClientRow[]>(`/clients${toQueryString(filters)}`);
}

export async function fetchClient(id: string) {
  return apiRequest<ClientDetail>(`/clients/${id}`);
}

export async function createClient(payload: ClientPayload) {
  return apiRequest<ClientDetail>('/clients', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateClient(id: string, payload: Partial<ClientPayload>) {
  return apiRequest<ClientDetail>(`/clients/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function deleteClient(id: string) {
  return apiRequest<{ success: boolean }>(`/clients/${id}`, {
    method: 'DELETE'
  });
}

export async function addClientContact(
  id: string,
  payload: {
    contactType: ClientContact['contactType'];
    value: string;
    isPrimary?: boolean;
    comment?: string;
  }
) {
  return apiRequest<ClientContact>(`/clients/${id}/contacts`, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateClientContact(
  id: string,
  contactId: string,
  payload: Partial<ClientContact>
) {
  return apiRequest<ClientContact>(`/clients/${id}/contacts/${contactId}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function deleteClientContact(id: string, contactId: string) {
  return apiRequest<{ success: boolean }>(`/clients/${id}/contacts/${contactId}`, {
    method: 'DELETE'
  });
}

export async function addClientComment(id: string, text: string) {
  return apiRequest<ClientComment>(`/clients/${id}/comments`, {
    method: 'POST',
    body: JSON.stringify({ text })
  });
}

export async function uploadClientFile(id: string, file: File, comment: string) {
  const formData = new FormData();
  formData.set('file', file);

  if (comment) {
    formData.set('comment', comment);
  }

  return apiRequest<ClientFile>(`/clients/${id}/files`, {
    method: 'POST',
    body: formData
  });
}

export async function fetchClientHistory(id: string) {
  return apiRequest<ClientHistoryItem[]>(`/clients/${id}/history`);
}

export type LeadStatus = 'new' | 'assigned' | 'in_progress' | 'converted' | 'closed';

export type LeadRow = {
  id: string;
  source?: string | null;
  site?: string | null;
  pageUrl?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  telegram?: string | null;
  message?: string | null;
  productInterest?: string | null;
  city?: string | null;
  ipAddress?: string | null;
  status: LeadStatus;
  responsibleUser?: ClientUserSummary | null;
  client?: Pick<ClientRow, 'id' | 'name' | 'type' | 'status'> | null;
  clientId?: string | null;
  dealId?: string | null;
  receivedAt: string;
  firstResponseAt?: string | null;
  closedAt?: string | null;
  closeReason?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
};

export type LeadDetail = LeadRow;

export type LeadFilters = {
  search?: string;
  status?: string;
  source?: string;
  city?: string;
  responsibleUserId?: string;
  overdue?: boolean;
};

export type LeadPayload = {
  source?: string;
  site?: string;
  pageUrl?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  name?: string;
  phone?: string;
  email?: string;
  telegram?: string;
  message?: string;
  productInterest?: string;
  city?: string;
  ipAddress?: string;
  status?: LeadStatus;
  responsibleUserId?: string;
};

export type LeadHistoryItem = ClientHistoryItem;

export async function fetchLeads(filters: LeadFilters = {}) {
  return apiRequest<LeadRow[]>(`/leads${toQueryString(filters)}`);
}

export async function fetchLead(id: string) {
  return apiRequest<LeadDetail>(`/leads/${id}`);
}

export async function createLead(payload: LeadPayload) {
  return apiRequest<LeadDetail>('/leads', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateLead(id: string, payload: Partial<LeadPayload>) {
  return apiRequest<LeadDetail>(`/leads/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function assignLead(id: string, responsibleUserId: string) {
  return apiRequest<LeadDetail>(`/leads/${id}/assign`, {
    method: 'POST',
    body: JSON.stringify({ responsibleUserId })
  });
}

export async function closeLead(id: string, closeReason: string) {
  return apiRequest<LeadDetail>(`/leads/${id}/close`, {
    method: 'POST',
    body: JSON.stringify({ closeReason })
  });
}

export async function convertLeadToClient(id: string, clientId?: string) {
  return apiRequest<LeadDetail>(`/leads/${id}/convert-to-client`, {
    method: 'POST',
    body: JSON.stringify(clientId ? { clientId } : {})
  });
}

export async function convertLeadToDeal(id: string) {
  return apiRequest<LeadDetail>(`/leads/${id}/convert-to-deal`, {
    method: 'POST'
  });
}

export async function fetchLeadHistory(id: string) {
  return apiRequest<LeadHistoryItem[]>(`/leads/${id}/history`);
}

export type TenderStatus =
  | 'found'
  | 'analysis'
  | 'product_check'
  | 'pricing'
  | 'documents'
  | 'submitted'
  | 'awaiting_result'
  | 'won'
  | 'contract'
  | 'delivery'
  | 'closing'
  | 'lost'
  | 'declined'
  | 'not_held'
  | 'missed';

export type TenderPriority = 'hot' | 'review' | 'wide';

export type TenderRow = {
  id: string;
  title: string;
  tenderNumber?: string | null;
  platform?: string | null;
  url?: string | null;
  customerName?: string | null;
  region?: string | null;
  // Decimal columns arrive as strings.
  nmck?: string | null;
  publishDate?: string | null;
  submissionDeadline?: string | null;
  auctionDate?: string | null;
  procurementLaw?: string | null;
  procedureType?: string | null;
  category?: string | null;
  priority?: TenderPriority | null;
  status: TenderStatus;
  takenAt?: string | null;
  responsibleUserId?: string | null;
  responsibleUser?: ClientUserSummary | null;
  requirements?: string | null;
  result?: string | null;
  margin?: string | null;
  comment?: string | null;
  source?: string | null;
  officialNumber?: string | null;
  officialUrl?: string | null;
  documentsUrl?: string | null;
  customerInn?: string | null;
  // Companies found by the customer's name; a person picks the right one.
  customerInnCandidates?: CounterpartyCandidate[] | null;
  customerInnSearchedAt?: string | null;
  payloadJson?: {
    sourceUrl?: string | null;
    sourceStatus?: string | null;
    matchConfidence?: string | null;
    includeReason?: string | null;
    matchedTerms?: string[];
    deliveryRegionEvidence?: string | null;
  } | null;
  firstSeenAt: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
};

export type TenderFilters = {
  search?: string;
  status?: string;
  priority?: string;
  responsibleUserId?: string;
  deadline?: string;
  onlyActual?: boolean;
  take?: string;
};

export type TenderPayload = {
  title: string;
  tenderNumber?: string;
  platform?: string;
  url?: string;
  customerName?: string;
  region?: string;
  nmck?: number;
  publishDate?: string;
  submissionDeadline?: string;
  auctionDate?: string;
  procurementLaw?: string;
  category?: string;
  // null clears the assignment.
  responsibleUserId?: string | null;
  requirements?: string;
  comment?: string;
  result?: string;
  margin?: number;
};

export type TenderSummary = {
  active: number;
  hot: number;
  closingSoon: number;
  unassigned: number;
  inWork: number;
};

export type TenderHistoryItem = ClientHistoryItem;

export async function fetchTenders(filters: TenderFilters = {}) {
  return apiRequest<{ items: TenderRow[]; total: number }>(`/tenders${toQueryString(filters)}`);
}

export async function fetchTenderSummary() {
  return apiRequest<TenderSummary>('/tenders/summary');
}

export async function fetchTender(id: string) {
  return apiRequest<TenderRow>(`/tenders/${id}`);
}

export async function createTender(payload: TenderPayload) {
  return apiRequest<TenderRow>('/tenders', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateTender(id: string, payload: Partial<TenderPayload>) {
  return apiRequest<TenderRow>(`/tenders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function changeTenderStatus(id: string, status: TenderStatus, result?: string) {
  return apiRequest<TenderRow>(`/tenders/${id}/change-status`, {
    method: 'POST',
    body: JSON.stringify({ status, result })
  });
}

export async function fetchTenderHistory(id: string) {
  return apiRequest<TenderHistoryItem[]>(`/tenders/${id}/history`);
}

export type IntegrationType =
  | 'site'
  | 'app'
  | 'avito'
  | 'vk'
  | 'telegram'
  | 'email'
  | 'tender_parser'
  | 'tender_tracker'
  | 'parser'
  | 'agent'
  | 'onec'
  | 'other';

export type IntegrationRow = {
  id: string;
  type: IntegrationType;
  name: string;
  code: string;
  status: 'active' | 'disabled';
  keyPrefix: string;
  description?: string | null;
  lastSyncAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

// Returned only by create and rotate-key: the key is never readable again.
export type IntegrationWithKey = IntegrationRow & { key: string };

export type IntegrationLogRow = {
  id: string;
  operation: string;
  status: string;
  requestJson?: unknown;
  responseJson?: unknown;
  errorMessage?: string | null;
  createdAt: string;
};

export async function fetchIntegrations() {
  return apiRequest<IntegrationRow[]>('/integrations');
}

export async function createIntegration(payload: {
  type: IntegrationType;
  name: string;
  code: string;
  description?: string;
}) {
  return apiRequest<IntegrationWithKey>('/integrations', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateIntegration(
  id: string,
  payload: { name?: string; description?: string; status?: 'active' | 'disabled' }
) {
  return apiRequest<IntegrationRow>(`/integrations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function rotateIntegrationKey(id: string) {
  return apiRequest<IntegrationWithKey>(`/integrations/${id}/rotate-key`, { method: 'POST' });
}

export async function fetchIntegrationLogs(id: string) {
  return apiRequest<IntegrationLogRow[]>(`/integrations/${id}/logs?limit=30`);
}

// "Поиск клиентов": companies found by an agent before any contact (JAXGO).
export type ProspectStatus =
  | 'new'
  | 'review'
  | 'qualified'
  | 'contact_approved'
  | 'in_progress'
  | 'won'
  | 'lost';

export type ConsentStatus = 'unknown' | 'opted_in' | 'not_allowed';

export type ProspectRow = {
  id: string;
  company: string;
  inn?: string | null;
  website?: string | null;
  domain?: string | null;
  country: string;
  city?: string | null;
  sector?: string | null;
  problem?: string | null;
  evidenceUrl?: string | null;
  evidenceNote?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  consentStatus: ConsentStatus;
  consentBasis?: string | null;
  score: number;
  scoreReason?: string | null;
  reviewReason?: string | null;
  status: ProspectStatus;
  proposalDraft?: string | null;
  responsibleUserId?: string | null;
  responsibleUser?: ClientUserSummary | null;
  clientId?: string | null;
  client?: { id: string; name: string } | null;
  source?: string | null;
  integration?: { id: string; name: string; code: string } | null;
  payloadJson?: Record<string, unknown> | null;
  firstSeenAt: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ProspectFilters = {
  search?: string;
  status?: ProspectStatus | '';
  source?: string;
  minScore?: string;
  onlyOpen?: boolean;
  take?: string;
};

export type ProspectSummary = {
  total: number;
  open: number;
  newLastDay: number;
  byStatus: Record<ProspectStatus, number>;
  bySource: { source: string; count: number }[];
};

export type ProspectImportResult = {
  success: true;
  received: number;
  created: number;
  updated: number;
  skipped: number;
  sentToReview: number;
  errors: { index: number; error: string }[];
};

export type ProspectPayload = Partial<
  Pick<
    ProspectRow,
    | 'company'
    | 'inn'
    | 'website'
    | 'country'
    | 'city'
    | 'sector'
    | 'problem'
    | 'evidenceUrl'
    | 'evidenceNote'
    | 'contactEmail'
    | 'contactPhone'
  >
> & { responsibleUserId?: string | null };

export type ProspectHistoryItem = ClientHistoryItem;

export async function fetchProspects(filters: ProspectFilters = {}) {
  return apiRequest<{ items: ProspectRow[]; total: number }>(`/prospects${toQueryString(filters)}`);
}

export async function fetchProspectSummary() {
  return apiRequest<ProspectSummary>('/prospects/summary');
}

export async function fetchProspectSources() {
  return apiRequest<string[]>('/prospects/sources');
}

export async function fetchProspect(id: string) {
  return apiRequest<ProspectRow>(`/prospects/${id}`);
}

export async function importProspects(payload: { csv?: string; items?: unknown[] }) {
  return apiRequest<ProspectImportResult>('/prospects/import', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function updateProspect(id: string, payload: ProspectPayload) {
  return apiRequest<ProspectRow>(`/prospects/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload)
  });
}

export async function changeProspectStatus(id: string, status: ProspectStatus, comment?: string) {
  return apiRequest<ProspectRow>(`/prospects/${id}/change-status`, {
    method: 'POST',
    body: JSON.stringify({ status, comment: comment || undefined })
  });
}

export async function setProspectConsent(id: string, consentStatus: ConsentStatus, basis?: string) {
  return apiRequest<ProspectRow>(`/prospects/${id}/consent`, {
    method: 'POST',
    body: JSON.stringify({ consentStatus, basis: basis || undefined })
  });
}

export async function addProspectNote(id: string, text: string) {
  return apiRequest<{ success: true }>(`/prospects/${id}/notes`, {
    method: 'POST',
    body: JSON.stringify({ text })
  });
}

export async function generateProspectProposal(id: string) {
  return apiRequest<ProspectRow>(`/prospects/${id}/proposal`, { method: 'POST' });
}

export async function createClientFromProspect(id: string) {
  return apiRequest<ProspectRow>(`/prospects/${id}/create-client`, { method: 'POST' });
}

export async function deleteProspect(id: string) {
  return apiRequest<{ success: true }>(`/prospects/${id}`, { method: 'DELETE' });
}

export async function fetchProspectHistory(id: string) {
  return apiRequest<ProspectHistoryItem[]>(`/prospects/${id}/history`);
}

// --- Counterparty checks ---------------------------------------------------

export type CounterpartyVerdict = 'ok' | 'attention' | 'risk' | 'not_found' | 'error';

export type CounterpartyCandidate = {
  inn: string;
  ogrn?: string;
  name: string;
  region?: string;
  address?: string;
  status?: string;
};

export type CounterpartySummary = {
  inn: string;
  kind: 'company' | 'entrepreneur';
  name: string;
  fullName?: string;
  ogrn?: string;
  status?: string;
  active: boolean;
  liquidation?: { date?: string; reason?: string };
  registeredAt?: string;
  region?: string;
  address?: string;
  okved?: string;
  employees?: number;
  taxDebt?: number;
  reliability?: {
    balance?: { positive: number; attention: number; negative: number };
    scale?: number;
    nominal?: { level: number; text?: string };
    financial?: { level: number; text?: string };
    positive: string[];
    attention: string[];
    negative: string[];
  };
  legalCases: {
    total: number;
    claimSum: number;
    last12Months: number;
    items: { number?: string; date?: string; court?: string; claim?: number; url?: string; plaintiff?: string }[];
  };
  enforcements: {
    count: number;
    debtLeft: number;
    items: { number?: string; date?: string; subject?: string; debt?: number; left?: number }[];
  };
  finances?: { year: number; revenue?: number; profit?: number }[];
};

export type CounterpartyCheck = {
  id: string;
  inn: string;
  ogrn?: string | null;
  name?: string | null;
  kind: 'company' | 'entrepreneur';
  verdict: CounterpartyVerdict;
  reasonsJson: string[];
  summaryJson?: CounterpartySummary | null;
  requestsUsed: number;
  trigger: 'manual' | 'tender' | 'prospect' | 'client';
  entityType?: string | null;
  entityId?: string | null;
  error?: string | null;
  checkedAt: string;
  checkedBy?: { id: string; fullName: string } | null;
};

export type CounterpartyCheckResult = {
  check: CounterpartyCheck | null;
  client: { id: string; name: string } | null;
};

export type CounterpartyStatus = {
  configured: boolean;
  requestsToday: number;
  autoRequestsToday: number;
  autoDailyLimit: number;
  checko: { todayRequestCount?: number; balance?: number };
};

export async function fetchCounterpartyStatus() {
  return apiRequest<CounterpartyStatus>('/counterparty/status');
}

export async function fetchCounterpartyChecks(filters: { search?: string; verdict?: string; take?: number } = {}) {
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') {
      query.set(key, String(value));
    }
  }

  return apiRequest<{ items: CounterpartyCheck[]; total: number }>(`/counterparty/checks?${query.toString()}`);
}

export async function fetchLatestCounterpartyCheck(inn: string) {
  return apiRequest<CounterpartyCheckResult>(`/counterparty/checks/latest?inn=${encodeURIComponent(inn)}`);
}

export async function runCounterpartyCheck(payload: {
  inn: string;
  force?: boolean;
  entityType?: 'tender' | 'client' | 'prospect';
  entityId?: string;
}) {
  return apiRequest<CounterpartyCheckResult>('/counterparty/check', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export async function searchCounterparties(query: string) {
  return apiRequest<CounterpartyCandidate[]>(`/counterparty/search?query=${encodeURIComponent(query)}`);
}

export async function setTenderCustomerInn(id: string, inn: string) {
  return apiRequest<TenderRow>(`/tenders/${id}/customer-inn`, {
    method: 'POST',
    body: JSON.stringify({ inn })
  });
}
