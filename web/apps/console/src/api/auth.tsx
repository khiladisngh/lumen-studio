import { Button, Dialog, LockIcon, Pill, StatusChip, UnlockIcon } from "@lumen/design-system";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import {
  isApiError,
  queryKeys,
  setApiAuthSnapshot,
  studioApi,
  type ApiError,
} from "./client";
import type { AuthMeResponse } from "./types";

const STUDIO_TOKEN_KEY = "lumen:studio-bearer-token";
const SOCIAL_TOKEN_KEY = "lumen:social-bearer-token";

export const SANDBOX_PREVIEW_LABEL = "Sandbox Preview · Live API Disconnected";

function readSessionValue(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.sessionStorage.getItem(key);
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeSessionValue(key: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value && value.trim().length > 0) {
      window.sessionStorage.setItem(key, value.trim());
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted sessionStorage contexts.
  }
}

export interface AuthContextValue {
  studioToken: string | null;
  socialToken: string | null;
  actor: AuthMeResponse | null;
  authError: ApiError | null;
  isVerifying: boolean;
  isAuthenticated: boolean;
  isSandboxPreview: boolean;
  isHuman: boolean;
  canApproveSpend: boolean;
  sessionModalOpen: boolean;
  openSessionModal: () => void;
  closeSessionModal: () => void;
  setSessionTokens: (tokens: { studioToken: string | null; socialToken?: string | null }) => void;
  clearSession: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const queryClient = useQueryClient();

  const [studioToken, setStudioTokenState] = useState<string | null>(() =>
    readSessionValue(STUDIO_TOKEN_KEY),
  );
  const [socialToken, setSocialTokenState] = useState<string | null>(() =>
    readSessionValue(SOCIAL_TOKEN_KEY),
  );
  const [sessionModalOpen, setSessionModalOpen] = useState(false);

  // Keep API client auth snapshot synchronized before any child query executes.
  setApiAuthSnapshot({ studioToken, socialToken });

  const hasToken = Boolean(studioToken);

  const authMeQuery = useQuery({
    queryKey: [...queryKeys.authMe, studioToken ?? "sandbox"],
    queryFn: ({ signal }) => studioApi.getAuthMe({ signal, studioToken }),
    enabled: hasToken,
    retry: false,
    staleTime: 60_000,
  });

  const actor = hasToken ? (authMeQuery.data ?? null) : null;
  const authError = hasToken && isApiError(authMeQuery.error) ? authMeQuery.error : null;
  const isAuthenticated = hasToken && actor !== null && authError === null;
  const isSandboxPreview = !hasToken;

  const setSessionTokens = useCallback(
    (tokens: { studioToken: string | null; socialToken?: string | null }) => {
      const nextStudio = tokens.studioToken?.trim() || null;
      const nextSocial =
        tokens.socialToken !== undefined ? tokens.socialToken?.trim() || null : socialToken;

      writeSessionValue(STUDIO_TOKEN_KEY, nextStudio);
      writeSessionValue(SOCIAL_TOKEN_KEY, nextSocial);
      setApiAuthSnapshot({ studioToken: nextStudio, socialToken: nextSocial });
      setStudioTokenState(nextStudio);
      setSocialTokenState(nextSocial);
      void queryClient.invalidateQueries();
    },
    [queryClient, socialToken],
  );

  const clearSession = useCallback(() => {
    writeSessionValue(STUDIO_TOKEN_KEY, null);
    writeSessionValue(SOCIAL_TOKEN_KEY, null);
    setApiAuthSnapshot({ studioToken: null, socialToken: null });
    setStudioTokenState(null);
    setSocialTokenState(null);
    queryClient.clear();
  }, [queryClient]);

  const openSessionModal = useCallback(() => setSessionModalOpen(true), []);
  const closeSessionModal = useCallback(() => setSessionModalOpen(false), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      studioToken,
      socialToken,
      actor,
      authError,
      isVerifying: hasToken && authMeQuery.isPending,
      isAuthenticated,
      isSandboxPreview,
      isHuman: actor?.actor_kind === "human",
      canApproveSpend: Boolean(actor?.human_gates.includes("human:approve_spend")),
      sessionModalOpen,
      openSessionModal,
      closeSessionModal,
      setSessionTokens,
      clearSession,
    }),
    [
      actor,
      authError,
      authMeQuery.isPending,
      clearSession,
      closeSessionModal,
      hasToken,
      isAuthenticated,
      isSandboxPreview,
      openSessionModal,
      sessionModalOpen,
      setSessionTokens,
      socialToken,
      studioToken,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <OperatorSessionDialog
        open={sessionModalOpen}
        onOpenChange={setSessionModalOpen}
        studioToken={studioToken}
        socialToken={socialToken}
        actor={actor}
        authError={authError}
        isSandboxPreview={isSandboxPreview}
        onSave={(nextStudio, nextSocial) => {
          setSessionTokens({ studioToken: nextStudio, socialToken: nextSocial });
          setSessionModalOpen(false);
        }}
        onDisconnect={() => {
          clearSession();
          setSessionModalOpen(false);
        }}
      />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be called inside <AuthProvider>");
  }
  return ctx;
}

interface OperatorSessionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studioToken: string | null;
  socialToken: string | null;
  actor: AuthMeResponse | null;
  authError: ApiError | null;
  isSandboxPreview: boolean;
  onSave: (studioToken: string | null, socialToken: string | null) => void;
  onDisconnect: () => void;
}

function OperatorSessionDialog({
  open,
  onOpenChange,
  studioToken,
  socialToken,
  actor,
  authError,
  isSandboxPreview,
  onSave,
  onDisconnect,
}: OperatorSessionDialogProps) {
  const formKey = `${open ? "open" : "closed"}:${studioToken ?? ""}:${socialToken ?? ""}`;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Operator Session"
      description="Authenticate with a signed Studio Bearer token. Tokens are stored in sessionStorage for this browser tab only."
      footer={
        <>
          {!isSandboxPreview ? (
            <Button variant="outline" size="sm" onClick={onDisconnect}>
              Disconnect (Sandbox Preview)
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" type="submit" form="operator-session-form">
            Connect Session
          </Button>
        </>
      }
    >
      <OperatorSessionForm
        key={formKey}
        initialStudioToken={studioToken ?? ""}
        initialSocialToken={socialToken ?? ""}
        actor={actor}
        authError={authError}
        onSave={onSave}
      />
    </Dialog>
  );
}

interface OperatorSessionFormProps {
  initialStudioToken: string;
  initialSocialToken: string;
  actor: AuthMeResponse | null;
  authError: ApiError | null;
  onSave: (studioToken: string | null, socialToken: string | null) => void;
}

function OperatorSessionForm({
  initialStudioToken,
  initialSocialToken,
  actor,
  authError,
  onSave,
}: OperatorSessionFormProps) {
  const [draftStudio, setDraftStudio] = useState(initialStudioToken);
  const [draftSocial, setDraftSocial] = useState(initialSocialToken);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSave(draftStudio.trim() || null, draftSocial.trim() || null);
  };

  return (
    <form
      id="operator-session-form"
      onSubmit={handleSubmit}
      style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--p-space-3)",
          flexWrap: "wrap",
        }}
      >
        {actor ? (
          <StatusChip
            tone="ok"
            label={`Authenticated: ${actor.actor_id} (${actor.actor_kind})`}
          />
        ) : authError ? (
          <StatusChip tone="alarm" label={`Auth Error (${authError.status}): ${authError.detail}`} />
        ) : (
          <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
        )}
        {actor ? (
          <Pill mono tone={actor.human_gates.length > 0 ? "ok" : "neutral"}>
            {actor.human_gates.length > 0 ? <UnlockIcon size={12} /> : <LockIcon size={12} />}
            {actor.human_gates.length > 0 ? `${actor.human_gates.length} human gate(s)` : "read-only gates"}
          </Pill>
        ) : null}
      </div>

      <label
        htmlFor="session-studio-token"
        style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}
      >
        <span
          className="lumen-mono"
          style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}
        >
          Studio Operator Bearer Token
        </span>
        <input
          id="session-studio-token"
          name="studioToken"
          type="password"
          autoComplete="off"
          value={draftStudio}
          onChange={(e) => setDraftStudio(e.target.value)}
          placeholder="Paste signed HS256 operator JWT"
          className="shell-input"
        />
      </label>

      <label
        htmlFor="session-social-token"
        style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}
      >
        <span
          className="lumen-mono"
          style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}
        >
          Optional Social Plane Bearer Token
        </span>
        <input
          id="session-social-token"
          name="socialToken"
          type="password"
          autoComplete="off"
          value={draftSocial}
          onChange={(e) => setDraftSocial(e.target.value)}
          placeholder="Optional: forwarded as X-Lumen-Social-Authorization"
          className="shell-input"
        />
      </label>

      <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
        Leave blank to stay in Sandbox Preview mode with live API calls suspended. Human operators
        omit the Social token when the server manages upstream credentials.
      </p>
    </form>
  );
}
