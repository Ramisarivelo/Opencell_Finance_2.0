"use client";

import { Trash2, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { ROLES, type Role } from "@/lib/core/roles";
import { type AccessState, grantAccess, revokeAccess } from "../actions";

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export function AccessManager({ initial }: { initial: AccessState }) {
  const t = useTranslations("access");
  const f = useFormat();
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [revoking, setRevoking] = useState<string | null>(null);

  async function run(work: () => Promise<AccessState>, success: string): Promise<boolean> {
    setBusy(true);
    try {
      setState(await work());
      toast.success(success);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    const ok = await run(
      () => grantAccess({ email, name, role }),
      t("add.done", { email: email.trim().toLowerCase(), role: t(`roles.${role}`) }),
    );
    if (ok) {
      setEmail("");
      setName("");
    }
  }

  return (
    <div className="space-y-6">
      <section className="glass p-4">
        <h2 className="font-heading text-base font-semibold text-ink">{t("legendTitle")}</h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          {ROLES.map((r) => (
            <div key={r} className="rounded-md border border-border/60 p-3">
              <dt>
                <Badge variant={r === "admin" ? "brand" : r === "editor" ? "info" : "secondary"}>
                  {t(`roles.${r}`)}
                </Badge>
              </dt>
              <dd className="mt-1.5 text-xs text-muted-foreground">{t(`roleHelp.${r}`)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="glass p-4">
        <h2 className="font-heading text-base font-semibold text-ink">{t("add.title")}</h2>
        <form
          className="mt-3 grid gap-3 md:grid-cols-[2fr_1.5fr_1fr_auto] md:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <div className="space-y-1">
            <label htmlFor="access-email" className="text-xs font-medium text-ink-2">
              {t("add.email")}
            </label>
            <Input
              id="access-email"
              type="email"
              required
              placeholder={t("add.emailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="access-name" className="text-xs font-medium text-ink-2">
              {t("add.name")}
            </label>
            <Input id="access-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("add.role")}
            <select className={field} value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`roles.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={busy || !email.trim()}>
            <UserPlus aria-hidden /> {t("add.submit")}
          </Button>
        </form>
      </section>

      <section className="glass p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="font-heading text-base font-semibold text-ink">{t("list.title")}</h2>
          <span className="text-xs text-muted-foreground">
            {t("list.count", { count: state.entries.length })}
          </span>
        </div>
        <div className="overflow-x-auto">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow>
                <TableHead>{t("list.user")}</TableHead>
                <TableHead className="w-48">{t("list.role")}</TableHead>
                <TableHead>{t("list.grantedBy")}</TableHead>
                <TableHead className="w-32 text-right">
                  <span className="sr-only">{t("list.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.entries.map((entry) => {
                const mine = entry.email === state.me;
                const frozen = entry.locked || mine;
                return (
                  <TableRow key={entry.email}>
                    <TableCell>
                      <div className="font-medium text-ink">
                        {entry.name ?? entry.email} {mine && <Badge variant="ink">{t("list.you")}</Badge>}
                      </div>
                      {entry.name && <div className="text-xs text-muted-foreground">{entry.email}</div>}
                    </TableCell>
                    <TableCell>
                      {entry.locked ? (
                        <span className="flex items-center gap-2">
                          <Badge variant="brand">{t("roles.admin")}</Badge>
                          <span className="text-xs text-muted-foreground">{t("list.locked")}</span>
                        </span>
                      ) : (
                        <select
                          className={field}
                          aria-label={`${t("list.role")} — ${entry.email}`}
                          value={entry.role}
                          disabled={busy || frozen}
                          title={mine ? t("list.selfProtected") : undefined}
                          onChange={(e) =>
                            void run(
                              () => grantAccess({ email: entry.email, role: e.target.value as Role }),
                              t("list.roleChanged", {
                                email: entry.email,
                                role: t(`roles.${e.target.value as Role}`),
                              }),
                            )
                          }
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {t(`roles.${r}`)}
                            </option>
                          ))}
                        </select>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {entry.createdBy}
                      {entry.createdAt && ` · ${f.date(entry.createdAt.slice(0, 10))}`}
                    </TableCell>
                    <TableCell className="text-right">
                      {!frozen && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-destructive hover:text-destructive"
                          disabled={busy}
                          onClick={() => setRevoking(entry.email)}
                        >
                          <Trash2 aria-hidden /> {t("list.revoke")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
              {state.entries.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                    {t("list.empty")}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <AlertDialog open={revoking !== null} onOpenChange={(open) => !open && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("revoke.title", { email: revoking ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("revoke.text")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("revoke.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={async () => {
                const target = revoking;
                setRevoking(null);
                if (target) await run(() => revokeAccess(target), t("revoke.done", { email: target }));
              }}
            >
              {t("revoke.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
