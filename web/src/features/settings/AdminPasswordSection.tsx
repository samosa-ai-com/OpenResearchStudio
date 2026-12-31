import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/Fold";
import { Input } from "@/components/ui/input";
import { LoadError } from "@/components/ui/listParts";
import { Skeleton } from "@/components/ui/skeleton";
import { factLinkClass } from "@/components/ui/status";
import { pushToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { Field } from "@/features/studio/pipeline/Field";
import {
  formatErrorMessage,
  type AdminPasswordClearRequest,
  type AdminPasswordClearResponse,
  type AdminPasswordSetRequest,
  type AdminPasswordSetResponse,
  type AuthStatusResponse,
} from "./utils";

export function AdminPasswordSection() {
  const queryClient = useQueryClient();

  // The Network tab and the setup steps ask for the same fact under their own names.
  const refreshAccess = () => {
    for (const key of ["auth-status", "auth", "settings"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [clearCurrentPassword, setClearCurrentPassword] = useState("");
  const [setError, setSetError] = useState<string | null>(null);
  const [clearError, setClearError] = useState<string | null>(null);

  const authStatusQuery = useQuery({
    queryKey: ["auth-status"],
    queryFn: () => api.get<AuthStatusResponse>("/api/v1/auth/status"),
  });
  const passwordWasSet = authStatusQuery.data?.password_set ?? false;

  const setPasswordMutation = useMutation({
    mutationFn: (payload: AdminPasswordSetRequest) =>
      api.post<AdminPasswordSetResponse>("/api/v1/auth/password", payload),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSetError(null);
      refreshAccess();
      pushToast(passwordWasSet ? "Password changed" : "Password set");
    },
    onError: (err) => {
      setSetError(formatErrorMessage(err, "Could not save the password."));
    },
  });

  const clearPasswordMutation = useMutation({
    mutationFn: (payload: AdminPasswordClearRequest) =>
      api.post<AdminPasswordClearResponse>(
        "/api/v1/auth/password/clear",
        payload
      ),
    onSuccess: () => {
      setClearCurrentPassword("");
      setClearError(null);
      refreshAccess();
      pushToast("Password removed");
    },
    onError: (err) => {
      setClearError(formatErrorMessage(err, "Could not remove the password."));
    },
  });

  if (authStatusQuery.isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-80 max-w-full" />
        <Skeleton className="h-9 w-64 max-w-full" />
        <Skeleton className="h-9 w-64 max-w-full" />
      </div>
    );
  }

  if (authStatusQuery.isError) {
    return (
      <LoadError
        what="your password settings"
        error={authStatusQuery.error}
        onRetry={() => void authStatusQuery.refetch()}
      />
    );
  }

  const status = authStatusQuery.data;
  if (!status) return null;

  const passwordSet = status.password_set;
  const lanModeEnabled = status.lan_mode_enabled;

  const handleSetSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (setPasswordMutation.isPending) return;
    if (passwordSet && !currentPassword) {
      setSetError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setSetError("Use at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setSetError("The two passwords are not the same.");
      return;
    }
    setSetError(null);
    setPasswordMutation.mutate({
      current_password: passwordSet ? currentPassword : null,
      new_password: newPassword,
      revoke_other_sessions: revokeOtherSessions,
    });
  };

  const handleClearSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearCurrentPassword || clearPasswordMutation.isPending) return;
    setClearError(null);
    clearPasswordMutation.mutate({
      current_password: clearCurrentPassword,
    });
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        {passwordSet
          ? "The studio asks for a password."
          : "No password. Anyone at this computer can open the studio."}
      </p>

      <form onSubmit={handleSetSubmit} className="space-y-3">
        {passwordSet && (
          <Field label="Current password" className="max-w-sm">
            <Input
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </Field>
        )}
        <Field label="New password" className="max-w-sm">
          <Input
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </Field>
        <Field label="Repeat it" className="max-w-sm">
          <Input
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </Field>

        {passwordSet && (
          <label className="flex w-fit items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={revokeOtherSessions}
              onChange={(e) => setRevokeOtherSessions(e.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            Sign out everywhere else
          </label>
        )}

        {setError && (
          <p role="alert" className="text-sm text-danger">
            {setError}
          </p>
        )}

        <Button
          type="submit"
          size="sm"
          disabled={setPasswordMutation.isPending}
        >
          {passwordSet ? "Change password" : "Set password"}
        </Button>
      </form>

      {passwordSet && (
        <Fold title="Remove the password">
          {lanModeEnabled ? (
            <p className="text-sm">
              Other devices can open the studio, so it needs a password. You can
              change that under{" "}
              <Link to="/settings?tab=network" className={factLinkClass}>
                Network
              </Link>
              .
            </p>
          ) : (
            <form onSubmit={handleClearSubmit} className="space-y-3">
              <Field label="Your password" className="max-w-sm">
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={clearCurrentPassword}
                  onChange={(e) => setClearCurrentPassword(e.target.value)}
                />
              </Field>
              {clearError && (
                <p role="alert" className="text-sm text-danger">
                  {clearError}
                </p>
              )}
              <Button
                type="submit"
                variant="outline"
                size="sm"
                className="text-danger"
                disabled={
                  !clearCurrentPassword || clearPasswordMutation.isPending
                }
              >
                Remove password
              </Button>
            </form>
          )}
        </Fold>
      )}
    </div>
  );
}
