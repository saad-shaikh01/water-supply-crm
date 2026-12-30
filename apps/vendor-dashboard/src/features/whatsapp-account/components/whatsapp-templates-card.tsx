'use client';

import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Loader2, Pencil, RefreshCw, Send } from 'lucide-react';
import { toast } from 'sonner';
import {
  Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label,
} from '@water-supply-crm/ui';
import type { SubmitTemplatesResult, TemplateItem } from '../api/whatsapp-account.api';
import {
  useEditWhatsAppTemplate, useSaveWhatsAppSettings, useSubmitWhatsAppTemplates, useSyncWhatsAppTemplates, useWhatsAppTemplates, useWhatsAppTemplateText, waErrorOf,
} from '../hooks/use-whatsapp-account';

const STATUS_STYLE: Record<string, { label: string; className: string }> = {
  APPROVED: { label: 'Approved', className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' },
  PENDING: { label: 'In review', className: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  IN_APPEAL: { label: 'In appeal', className: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  REJECTED: { label: 'Rejected', className: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300' },
  PAUSED: { label: 'Paused', className: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300' },
  DISABLED: { label: 'Disabled', className: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300' },
  NOT_FOUND: { label: 'Not created yet', className: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-500/15 dark:text-zinc-300' },
  UNKNOWN: { label: 'Not checked', className: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-500/15 dark:text-zinc-400' },
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error('Could not copy — select the text and copy it manually');
        }
      }}
    >
      {done ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />} {label}
    </Button>
  );
}

/** Statuses for which the template exists on WhatsApp, so its real text can be read from there. */
const ON_WHATSAPP = ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'IN_APPEAL', 'DISABLED', 'FLAGGED'];
const EDITABLE = ['APPROVED', 'REJECTED', 'PAUSED'];

const variablesIn = (text: string) => (text.match(/\{\{\d+\}\}/g) ?? []).sort();

/** Same rules as the server (`checkCustomBody`), shown while typing. */
function bodyProblem(t: TemplateItem, text: string): string | null {
  const body = text.trim();
  if (!body) return 'The message text is empty';
  const wanted = variablesIn(t.rawBody);
  if (variablesIn(body).join() !== wanted.join()) {
    return wanted.length ? `Keep each of these variables exactly once: ${wanted.join(' ')}` : 'This template has no variables — remove the {{…}}';
  }
  if (/[{}]/.test(body.replace(/\{\{\d+\}\}/g, ''))) return 'The characters { } are only allowed in the variables';
  if (/^\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}$/.test(body)) return 'A variable cannot be at the very start or end of the message';
  if (body.length > 1024) return `Too long: ${body.length} of 1024 characters`;
  return null;
}

type EditTarget = { t: TemplateItem; text: string; live: boolean };

function TemplateRow({ t, bodyText, canManage, vendorId, hasAccount, onSubmit, onEdit }: {
  t: TemplateItem; bodyText: string; canManage: boolean; vendorId?: string; hasAccount: boolean; onSubmit: (t: TemplateItem) => void; onEdit: (e: EditTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  const onWhatsApp = ON_WHATSAPP.includes(t.status);
  // The text on WhatsApp may differ from our standard one (edited here or in WhatsApp Manager) — show the real one.
  const live = useWhatsAppTemplateText(t.name, vendorId, open && onWhatsApp && canManage && hasAccount);
  const liveText = live.data?.body;
  const shownText = liveText || bodyText;
  const st = STATUS_STYLE[t.status] ?? { label: t.status, className: 'bg-zinc-100 text-zinc-700' };
  const header = t.header.type === 'NONE' ? 'None' : t.header.type === 'TEXT' ? `Text — "${t.header.text}"` : `${t.header.type === 'DOCUMENT' ? 'Document (PDF)' : 'Image'} — upload any sample file`;
  return (
    <div className="rounded-xl border border-border/50">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 p-3 text-left" aria-expanded={open}>
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {t.title} {t.required && <span className="ml-1 text-[10px] font-bold uppercase text-primary">required</span>}
            {t.internal && <span className="ml-1 text-[10px] font-bold uppercase text-muted-foreground">staff</span>}
          </p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">{t.finalName}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${st.className}`}>{st.label}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-border/50 p-4 text-sm">
          <p className="text-xs text-muted-foreground">{t.usedFor}</p>
          {t.rejectedReason && <p className="text-xs font-medium text-destructive">Meta rejected it: {t.rejectedReason}</p>}
          <dl className="grid gap-2 text-xs sm:grid-cols-3">
            <div><dt className="text-muted-foreground">Name (exact)</dt><dd className="font-mono">{t.finalName}</dd></div>
            <div><dt className="text-muted-foreground">Category / language</dt><dd>Utility · English</dd></div>
            <div><dt className="text-muted-foreground">Header</dt><dd>{header}</dd></div>
          </dl>
          <div>
            <p className="mb-1 text-xs text-muted-foreground">
              {liveText ? 'Current text on WhatsApp' : onWhatsApp ? 'Standard text (the text on WhatsApp may differ)' : 'Body (copy exactly — line breaks matter)'}
            </p>
            {live.isFetching && !liveText ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the text from WhatsApp…</p>
            ) : (
              <pre className="whitespace-pre-wrap rounded-lg bg-accent/40 p-3 text-xs leading-relaxed">{shownText}</pre>
            )}
            {live.isError && <p className="mt-1 text-[11px] text-destructive" role="alert">{waErrorOf(live.error, 'Could not read the text from WhatsApp')}</p>}
          </div>
          <div>
            <p className="mb-1 text-xs text-muted-foreground">Variables &amp; sample values (Meta asks for a sample of each)</p>
            <ul className="space-y-0.5 text-xs">
              {t.variables.map((v, i) => (
                <li key={i}><span className="font-mono">{`{{${i + 1}}}`}</span> — {v} · sample: <span className="font-mono">{t.sample[i]}</span></li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && t.canSubmit && (
              <Button type="button" size="sm" onClick={() => onSubmit(t)}>
                <Send className="mr-1.5 h-3.5 w-3.5" /> Submit to Meta
              </Button>
            )}
            {canManage && t.canSubmit && (
              <Button type="button" variant="outline" size="sm" onClick={() => onEdit({ t, text: bodyText, live: false })}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit text
              </Button>
            )}
            {canManage && EDITABLE.includes(t.status) && live.data?.editable && (
              <Button type="button" variant="outline" size="sm" onClick={() => onEdit({ t, text: live.data.body, live: true })}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit text
              </Button>
            )}
            <CopyButton text={t.finalName} label="Copy name" />
            <CopyButton text={shownText} label="Copy body" />
          </div>
          {canManage && !t.canSubmit && t.submitBlockedReason && <p className="text-[11px] text-muted-foreground">{t.submitBlockedReason}</p>}
        </div>
      )}
    </div>
  );
}

export function WhatsAppTemplatesCard({ vendorId, canManage }: { vendorId?: string; canManage: boolean }) {
  const { data, isLoading, isError } = useWhatsAppTemplates(vendorId);
  const sync = useSyncWhatsAppTemplates(vendorId);
  const save = useSaveWhatsAppSettings(vendorId);
  const submit = useSubmitWhatsAppTemplates(vendorId);
  const [suffix, setSuffix] = useState<string | null>(null);
  const [includeOptional, setIncludeOptional] = useState(false);
  // Wording: by default NO business name in the text. The owner can switch it on and type the name right before submitting.
  const [useName, setUseName] = useState(false);
  const [nameInput, setNameInput] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ items: TemplateItem[] } | null>(null);
  const [result, setResult] = useState<SubmitTemplatesResult | null>(null);
  const edit = useEditWhatsAppTemplate(vendorId);
  const [editing, setEditing] = useState<EditTarget | null>(null);

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading templates…
      </div>
    );
  }
  if (isError || !data) return null;

  const suffixValue = suffix ?? data.templateSuffix ?? '';
  const nameValue = (nameInput ?? data.brand).replace(/\s+/g, ' ').trim();
  const nameError = !useName ? null : !nameValue ? 'Type the business name to use' : /[{}*_~`]/.test(nameValue) ? 'The name must not contain { } * _ ~ or `' : null;
  const bodyOf = (t: TemplateItem) => (useName ? t.rawBody.split('{{brand}}').join(nameValue || data.brand) : t.neutralBody);
  const customer = data.items.filter((i) => !i.internal);
  const staff = data.items.filter((i) => i.internal);
  // What "Submit missing" would send: required ones by default, everything missing with the checkbox.
  const missing = data.items.filter((i) => i.canSubmit && (includeOptional || i.required));
  const submitSingle = (t: TemplateItem) => { if (!nameError) setConfirm({ items: [t] }); };
  const submitMissing = () => { if (!nameError) setConfirm({ items: missing }); };
  const editProblem = editing ? bodyProblem(editing.t, editing.text) : null;
  const editBusy = edit.isPending || submit.isPending;
  const saveEdit = () => {
    if (!editing || editProblem) return;
    const { t, text, live } = editing;
    if (live) {
      edit.mutate({ name: t.name, body: text.trim() }, { onSuccess: () => setEditing(null) });
      return;
    }
    // Not on WhatsApp yet: create it with this text. The dialog stays open on failure so the typing is not lost.
    submit.mutate({ names: [t.name], customBody: text.trim() }, {
      onSuccess: (r) => {
        setResult(r);
        if (r.submitted.length) setEditing(null);
      },
    });
  };
  const rowProps = { canManage, vendorId, hasAccount: data.hasAccount, onSubmit: submitSingle, onEdit: setEditing };
  const runSubmit = () => {
    if (!confirm) return;
    // Send exactly the list the user just confirmed (not "whatever is missing now").
    submit.mutate({ names: confirm.items.map((i) => i.name), includeBrand: useName, ...(useName ? { brandName: nameValue } : {}) }, {
      onSuccess: (r) => {
        setResult(r);
        setConfirm(null);
      },
      onError: () => setConfirm(null),
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          Message templates
          <Badge variant="secondary">
            {data.approvedRequired} of {data.totalRequired} required approved
          </Badge>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          WhatsApp only delivers business messages that use templates approved by Meta. Press <b>Submit to Meta</b> to send the templates below for review, or <b>Edit text</b> to change the wording first (the {'{{1}}'} variables stay).
          {' '}Meta usually answers within minutes to a day; then press <b>Refresh status</b>. An approved or rejected template can be edited here too; it goes back to Meta for review (an approved one at most once a day, 10 times in 30 days).
          (You can still create them by hand in <b>Meta WhatsApp Manager → Message templates</b> with exactly the same name and text.)
          Messages whose template is not approved are skipped (never sent from anyone else&apos;s account).
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {data.sharedSender && (
          <div className="rounded-xl border border-border/50 bg-accent/30 p-3 text-xs text-muted-foreground" data-testid="shared-sender-note">
            This WhatsApp Business Account is also used by {data.sharedWithCount} other brand{data.sharedWithCount === 1 ? '' : 's'}. Template names are shared across it, so
            {data.templateSuffix ? (
              <> yours are named <span className="font-mono">&lt;name&gt;_{data.templateSuffix}</span> and carry your own business name.</>
            ) : (
              <> your brand uses the plain names — other brands must use a suffix.</>
            )}
          </div>
        )}

        {canManage && data.hasAccount && data.submitBlockedReason && (
          <p className="rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200" data-testid="submit-blocked">
            Submitting is not available yet: {data.submitBlockedReason}
          </p>
        )}

        {canManage && data.hasAccount && !data.submitBlockedReason && (
          <div className="rounded-xl border border-border/50 p-4" data-testid="wording-control">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={useName} onChange={(e) => setUseName(e.target.checked)} /> Write my business name in the message text
            </label>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {useName
                ? 'The name below is written into every template you submit now ("Thank you for choosing …"). Check the spelling — it cannot be changed here afterwards.'
                : 'Off: messages say "Thank you for choosing us." — no name that could be wrong. Customers still see your WhatsApp business name above the message.'}
            </p>
            {useName && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Input value={nameInput ?? data.brand} maxLength={60} onChange={(e) => setNameInput(e.target.value)} aria-label="Business name in the message text" className="h-10 max-w-sm bg-accent/30 border-border/50" />
                {nameError && <span className="text-xs text-destructive" role="alert">{nameError}</span>}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {canManage && data.hasAccount && !data.submitBlockedReason && (
            <>
              <Button type="button" size="sm" disabled={submit.isPending || missing.length === 0 || !!nameError} onClick={submitMissing}>
                {submit.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                Submit {missing.length} missing to Meta
              </Button>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input type="checkbox" checked={includeOptional} onChange={(e) => setIncludeOptional(e.target.checked)} /> Include optional &amp; staff templates
              </label>
            </>
          )}
          {canManage && data.hasAccount && (
            <Button type="button" variant="outline" size="sm" disabled={sync.isPending || !data.canSync} onClick={() => sync.mutate()}>
              {sync.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />} Refresh status
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            {!data.hasAccount
              ? 'Connect your WhatsApp number first to check template status.'
              : !data.canSync
                ? 'Re-enter your credentials including the WhatsApp Business Account ID to read template status.'
                : data.syncedAt
                  ? `Last checked ${new Date(data.syncedAt).toLocaleString()}`
                  : 'Not checked yet'}
          </span>
        </div>

        {canManage && data.canEdit && data.hasAccount && (
          <div className="rounded-xl border border-border/50 p-4">
            <Label className="text-sm font-semibold">Template name suffix</Label>
            <p className="mb-2 text-[11px] text-muted-foreground">
              This is your own setting. Leave it empty unless several brands share ONE WhatsApp Business Account — then each brand after the first uses its own short suffix (e.g. <span className="font-mono">lorem</span> →{' '}
              <span className="font-mono">delivery_receipt_lorem</span>) so template names and wording never collide with another brand.
            </p>
            <div className="flex gap-2">
              <Input value={suffixValue} onChange={(e) => setSuffix(e.target.value)} placeholder="(none)" className="h-10 max-w-xs bg-accent/30 border-border/50 font-mono" />
              <Button
                type="button"
                size="sm"
                disabled={save.isPending || suffixValue === (data.templateSuffix ?? '')}
                onClick={() => save.mutate(suffixValue.trim() ? suffixValue.trim().toLowerCase() : null, { onSuccess: () => setSuffix(null) })}
              >
                {save.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Save
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer messages</p>
          {customer.map((t) => <TemplateRow key={t.name} t={t} bodyText={bodyOf(t)} {...rowProps} />)}
        </div>
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Staff messages (optional)</p>
          {staff.map((t) => <TemplateRow key={t.name} t={t} bodyText={bodyOf(t)} {...rowProps} />)}
        </div>

        {result && (
          <div className="space-y-2 rounded-xl border border-border/50 p-4 text-xs" data-testid="submit-result">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold">Submission result</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => setResult(null)}>Dismiss</Button>
            </div>
            {result.aborted && <p className="font-medium text-destructive">{result.aborted}</p>}
            {result.submitted.length > 0 && (
              <div>
                <p className="font-semibold text-emerald-700 dark:text-emerald-300">Sent for review ({result.submitted.length})</p>
                <ul className="font-mono">{result.submitted.map((s) => <li key={s.finalName}>{s.finalName} — {s.status.toLowerCase()}</li>)}</ul>
              </div>
            )}
            {result.skipped.length > 0 && (
              <div>
                <p className="font-semibold text-muted-foreground">Skipped ({result.skipped.length})</p>
                <ul>{result.skipped.map((s) => <li key={s.finalName}><span className="font-mono">{s.finalName}</span> — {s.reason}</li>)}</ul>
              </div>
            )}
            {result.failed.length > 0 && (
              <div>
                <p className="font-semibold text-destructive">Failed ({result.failed.length})</p>
                <ul>{result.failed.map((s) => <li key={s.finalName}><span className="font-mono">{s.finalName}</span> — {s.message}</li>)}</ul>
              </div>
            )}
          </div>
        )}
      </CardContent>

      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o && !submit.isPending) setConfirm(null); }}>
        <DialogContent className="max-w-lg rounded-3xl">
          <DialogHeader>
            <DialogTitle>Submit {confirm?.items.length ?? 0} template{confirm?.items.length === 1 ? '' : 's'} to Meta?</DialogTitle>
            <DialogDescription>
              The text cannot be edited while Meta is reviewing it; Meta decides within minutes to a day.
            </DialogDescription>
            <p className="text-sm" data-testid="confirm-wording">
              Business name in the text: {useName ? <b>{nameValue}</b> : <b>none</b>}
              <span className="text-muted-foreground">{useName ? '' : ' (“Thank you for choosing us.”)'}</span>
            </p>
          </DialogHeader>
          <ul className="max-h-64 space-y-0.5 overflow-auto rounded-lg bg-accent/40 p-3 font-mono text-xs" data-testid="confirm-list">
            {confirm?.items.map((i) => <li key={i.finalName}>{i.finalName}</li>)}
          </ul>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submit.isPending} onClick={() => setConfirm(null)}>Cancel</Button>
            <Button type="button" disabled={submit.isPending || !confirm?.items.length} onClick={runSubmit}>
              {submit.isPending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Submit
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editing} onOpenChange={(o) => { if (!o && !editBusy) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-auto rounded-3xl">
          <DialogHeader>
            <DialogTitle>Edit message text — {editing?.t.title}</DialogTitle>
            <DialogDescription>Change the wording freely. Keep the variables: each one is filled in automatically when the message is sent.</DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="space-y-2">
              <textarea
                aria-label="Message text"
                value={editing.text}
                onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                rows={14}
                disabled={editBusy}
                className="w-full rounded-lg border border-border/50 bg-accent/30 p-3 font-mono text-xs leading-relaxed"
              />
              <ul className="space-y-0.5 text-xs text-muted-foreground">
                {editing.t.variables.map((v, i) => <li key={i}><span className="font-mono">{`{{${i + 1}}}`}</span> — {v}</li>)}
              </ul>
              {editProblem && <p className="text-xs text-destructive" role="alert">{editProblem}</p>}
              {editing.live && editing.t.status === 'APPROVED' && (
                <p className="rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
                  This template is approved and in use. Saving sends it back to Meta for review, and these messages may be <b>skipped until Meta approves</b> the new text. You can edit an approved template only once in 24 hours.
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={editBusy} onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="button" disabled={editBusy || !!editProblem} onClick={saveEdit}>
              {editBusy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} {editing?.live ? 'Save & send for review' : 'Submit to Meta'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
