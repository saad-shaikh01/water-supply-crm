# WhatsApp template submission from the portal

Status: IMPLEMENTED 2026-12-28 (backend + frontend, unit-tested; NOT yet smoke-tested against a real Meta WABA, NOT committed).
No migration. Deviations from the original plan, all deliberate:
- Shared-number rule is "block only when the names would COLLIDE" (same `assertSuffixFree` check as when the suffix is set),
  not "block every vendor without a suffix": the plain-name owner (Blue Ice) is unique by construction and changing its suffix
  would break its live sends. "Shared" is counted per WABA (other numbers of one WABA collide too), not only per account.
- Lock is in-process (per account) rather than Redis: Meta's unique-name rule + the pre-submit sync + "already exists" handling
  make a cross-process double submit harmless. No constructor change, so no existing wiring was touched.
- The bulk button sends the exact list of names the user confirmed (not "whatever is missing now").
- Wording (added same day, owner request): templates are submitted with NO business name by default (`renderNeutralBody`: "Thank you for choosing us."); the owner can switch a name on and TYPE it at submit time (`includeBrand` + `brandName`, 60 chars, no `{}*_~\``), so it can differ from Company Profile. No migration, no setting stored. Templates already on Meta are never changed by a new submit.
- Resubmit of REJECTED templates (section 5.4 / 5.6, needs `WhatsAppTemplate.metaId` + migration) is NOT built — awaiting owner decision.
Owner smoke test: one new vendor on a throwaway WABA -> Submit one text template -> appears PENDING in WhatsApp Manager -> Refresh
status; then a DOCUMENT one (needs `META_APP_ID` on the server and a token with `whatsapp_business_management`).

(original plan below)
Plan authored 2026-12-28.
Extends: `docs/features/multi-vendor-branding-and-whatsapp.md` §14 P3 ("auto-submit" was deliberately not built there).

## 1. Goal

Today `/dashboard/settings/whatsapp` shows the template catalogue and a read-only "Sync" (Meta -> us). A vendor
still has to open Meta WhatsApp Manager and create every template by hand. Goal: the vendor submits the
catalogue templates to Meta **from the portal**, one by one or "Submit all missing", and then watches review
status in the same page. Must work for dedicated numbers AND for numbers shared by several vendors (one WABA).

Non-goals: editing template text in the UI, MARKETING category, languages other than `en`, Meta webhook for
status push (polling/sync stays), Blue Ice's already-approved templates (never touched).

## 2. Current state (verified in code)

- `TEMPLATE_CATALOG` (`whatsapp/templates/template-catalog.ts`): name, title, header (`NONE|DOCUMENT|IMAGE|TEXT`),
  body with `{{1}}..` + `{{brand}}`, `variables`, `sample`, `required`, `internal`.
- `templateNameFor(base, suffix)` -> `<base>_<suffix>`; `renderTemplateBody(t, brand)` fills `{{brand}}`.
- `WhatsAppAccountService.getTemplates / syncVendorTemplates / syncAccountTemplates` (read only).
- Provider has `listTemplates` only. Interface: `providers/whatsapp-provider.interface.ts`.
- `WhatsAppTemplate` rows = mirror of Meta status, unique `(accountId, name, language)`.
- Shared sender: several `Vendor.whatsappAccountId` -> one `WhatsAppAccount`; per-vendor
  `Vendor.whatsappTemplateSuffix`; `assertSuffixFree(wabaId, suffix, vendorId)` already prevents two vendors
  on one WABA using the same suffix; replacing credentials of a shared sender is platform-admin only.
- Perms: `whatsapp:view` (read), `whatsapp:manage` (sync etc.).

## 3. Decisions (locked)

1. Submit = `POST /{waba-id}/message_templates`, category **UTILITY**, language **en** (catalogue default).
2. Template name = `templateNameFor(base, vendor suffix)`. Body = `renderTemplateBody(t, vendor brand)`.
3. **Shared sender**: submission is blocked unless the vendor has a suffix (a plain name would collide with the
   first brand, i.e. Blue Ice). Dedicated sender: suffix optional.
4. A vendor submits **only its own** final names. It can never submit/overwrite another brand's templates.
   Blue Ice (no suffix, existing approved names) is never re-submitted: anything already present on Meta
   (any status except REJECTED/DISABLED-new-name case) is skipped.
5. Vendor on a shared sender may submit (uses the account token) but cannot change credentials.
6. Idempotent: Meta "name already exists" (error 2388023 / subcode 2388024 style) is treated as
   "already submitted" -> sync and show real status, never an error toast.
7. Needs `whatsapp_business_management` on the token. Missing permission -> clear message, not a raw Graph error.
8. REJECTED templates: resubmit allowed only under a **new revision name**? NO — Meta forbids reusing a name for
   ~30 days after delete, and edit of a rejected template is via `POST /{template-id}`. V1: show reason, allow
   "Resubmit" through edit endpoint only for REJECTED; otherwise out of scope (listed in section 10).
9. Fix the `payment_overdue_warning` header mismatch first (see 5.1).

## 4. Meta API details to implement

Create: `POST https://graph.facebook.com/{ver}/{waba}/message_templates`
```
{ name, language:'en', category:'UTILITY',
  components:[
    { type:'HEADER', format:'DOCUMENT', example:{ header_handle:[<handle>] } }   // DOCUMENT / IMAGE
    { type:'HEADER', format:'TEXT', text:'Payment Received' }                    // TEXT (no variables)
    { type:'BODY', text:<body>, example:{ body_text:[ <sample[]> ] } }           // example only if variables>0
  ] }
```
- NONE header -> omit HEADER component.
- `example.body_text` is `[[s1,s2,...]]` (array of arrays), same order as `{{n}}`.
- Response `{ id, status:'PENDING'|'APPROVED'|'REJECTED', category }`.
- Header media sample handle (DOCUMENT/IMAGE): Resumable Upload API
  1. `POST /{app-id}/uploads?file_length=N&file_type=application/pdf&file_name=sample.pdf` -> `{ id: 'upload:...' }`
  2. `POST /{upload-id}` with header `Authorization: OAuth <token>`, `file_offset: 0`, raw bytes -> `{ h: '<handle>' }`
  Needs `META_APP_ID` (already used by Embedded Signup). Handle is per upload; cache per
  (account, file kind) for the duration of one "submit all" run only (handles expire).
- Sample PDF: tiny static asset generated once (a 1-page PDF "Sample document"), stored under
  `whatsapp/templates/assets/sample-document.pdf`; sample image similar (only if a catalogue template uses IMAGE).
- Errors: map Graph `error.code/error_subcode/error_user_msg` to readable text; never log token.

## 5. Backend work

### 5.1 Catalogue fixes (first, small)
- `payment_overdue_warning`: header `NONE` -> `DOCUMENT` (code `sendWarning` attaches the statement PDF; Meta rejects
  otherwise: #132012). Update `cloud-api-templates.md` note and `template-catalog.spec.ts` expectations.
- Spec: assert every catalogue entry's header matches how its sender calls `sendTemplate` (doc/image/none) via a
  static table, so this mismatch cannot recur silently.
- Add `payment_recorded_corrected` ONLY if the approved Blue Ice text is provided (currently unknown) — out of scope.

### 5.2 Provider (`meta-cloud-api.provider.ts` + interface)
- `createTemplate(creds, wabaId, payload): Promise<CreateTemplateResult>`
  `{ ok:true, id, status, category } | { ok:false, status, code, subcode, message, alreadyExists }`
- `uploadSampleMedia(creds, file:{buffer,mime,name}): Promise<{ ok:true, handle } | { ok:false,... }>` (needs `META_APP_ID`).
- Same timeout/abort/error-scrub pattern as `listTemplates`. Never retry a create automatically.
- Unit tests (`meta-cloud-api.provider.spec.ts`): payload shape per header type, body example nesting, alreadyExists
  mapping, no token in error text.

### 5.3 Service (`whatsapp-account.service.ts`)
New `buildSubmitPayload(t, brand, finalName)` (pure, in `templates/template-submit.ts`, unit tested):
header component by type, body + example, trims, validates `variables.length === sample.length`, rejects names
not matching `^[a-z0-9_]{1,512}$`.

New `submitVendorTemplates(vendorId, actor, { names?: string[]; includeOptional?: boolean })`:
1. Load vendor + account + token (`openSecret`). Guards (each a clear 400/403/409):
   - no account / not READY / no `wabaId` -> "Connect number first".
   - account shared (>1 vendor) and no suffix -> block ("Set a template suffix for your brand first").
   - go-live / gate: submission is NOT a customer message, so no gate. Impersonation: `@BlockWhenImpersonating()`.
2. Fresh `syncAccountTemplates(acct, true)` so we never submit what already exists.
3. Candidates = catalogue entries (filtered by `names`, `required` unless `includeOptional`) whose `finalName`
   is absent in `WhatsAppTemplate` for that account+language. REJECTED may be re-submitted only via 5.4.
4. Per template, **sequentially** with a small randomized delay (1-3 s, per project timing rule): upload sample
   media when header is DOCUMENT/IMAGE (one handle per kind per run), `createTemplate`, record result.
5. Upsert `WhatsAppTemplate` row (status from response, `syncedAt=now`) so UI updates instantly; run a final sync.
6. Audit log `SUBMIT` / `WhatsAppTemplate` per template (name, result), no secrets.
7. Return `{ submitted:[{name,status}], skipped:[{name,reason}], failed:[{name,message}] }` + fresh `getTemplates()`.
- Concurrency: per-account in-process/Redis lock (`whatsapp-template-submit:{accountId}`, 120 s) so two vendors on
  one shared WABA or a double click cannot interleave.
- Partial failure never aborts the batch; permission-missing error (code 200/10) aborts early with one message.

### 5.4 Resubmit rejected
`POST /{template-id}` with new components (Meta edit). Needs the Meta template `id`: add `metaId String?` to
`WhatsAppTemplate` (sync stores it: add `id` to the `fields=` list). Only for status REJECTED (and PAUSED not
applicable). Skippable for V1 if schedule tight — then UI shows reason + "Fix in Meta" note.

### 5.5 Controller / DTO / RBAC
- `POST /whatsapp/account/templates/submit` body `{ names?: string[]; includeOptional?: boolean }`,
  `@RequirePermissions('whatsapp:manage')`, `@BlockWhenImpersonating()`, throttle `2/2s, 5/min`.
- Super-admin mirror: `POST /vendors/:vendorId/whatsapp-account/templates/submit` (same service, `isSuperAdmin`),
  so the platform admin can submit on behalf of a vendor on a shared sender.
- No new permission (re-use `whatsapp:manage`) => `permissions.spec.ts` frozen count unchanged.
- `getTemplates()` response additions: per item `canSubmit`, `submitBlockedReason` (shared+no suffix, no waba,
  already on Meta), top-level `sharedSender: boolean`, `sharedWith` count (names only for super admin),
  `submitAvailable` (token has management scope unknown until first call -> optimistic).

### 5.6 Schema
- Only if 5.4 is included: `WhatsAppTemplate.metaId String?` (additive migration, nullable). Otherwise **no migration**.

## 6. Frontend (`apps/vendor-dashboard/src/features/whatsapp-account`)
- `whatsapp-account.api.ts` + `use-whatsapp-account.ts`: `submitTemplates` mutation (invalidate templates query).
- `whatsapp-templates-card.tsx`:
  - Per row: status badge (existing) + **Submit** button when `canSubmit`; disabled with tooltip showing
    `submitBlockedReason`.
  - Header actions: **Submit all missing** (required only) with checkbox "include optional/internal".
  - Confirm dialog: lists exact final names that will be sent, brand name, "Meta review takes minutes to 24 h;
    you cannot edit text after submission".
  - Result summary toast/dialog (submitted / already existed / failed with Meta message).
  - Shared sender banner: "This number is shared with N other brand(s). Your templates are named `<base>_<suffix>`."
    If no suffix: inline suffix field link/CTA to settings, submit disabled.
  - Auto "Sync" after submit; polling hint (no auto-poll loop; keep manual + daily sync).
- RBAC: buttons gated by `whatsapp:manage` (existing hook).
- Roman-Urdu not needed in UI (English UI, as rest of app).

## 7. Tests
Backend (jest, `cd apps/api-backend && npx jest -c jest.config.cts <path>`):
- `template-submit.spec.ts`: payload per header type; example nesting; variable/sample mismatch throws;
  brand injection; name regex; no "Blue Ice|Dasani" leakage in non-Blue-Ice payloads.
- provider spec: create success, alreadyExists, permission error, timeout, token never in message.
- service spec: shared+no-suffix blocked; dedicated no-suffix allowed; skips existing; REJECTED skipped (no 5.4);
  two vendors same WABA different suffix -> different names; lock prevents double run; partial failure result;
  audit rows written; `names` filter; optional excluded by default.
- catalogue spec: header-vs-sender table (5.1).
Frontend: card renders blocked states, confirm lists names, result summary (vitest, same style as
`embedded-signup-button.spec.tsx`). `npx tsc --noEmit -p apps/vendor-dashboard/tsconfig.json` (then
`git checkout` tsbuildinfo).

## 8. Rollout / safety
- No behaviour change for Blue Ice: no suffix, templates already APPROVED -> everything skipped.
- Submission never sends customer messages; no `WHATSAPP_GUARD_MODE` interaction.
- Do NOT run live against Meta in tests; provider is mocked. Owner smoke test = one new vendor on a throwaway
  number: submit one template, confirm it appears PENDING in WhatsApp Manager, sync, see status.
- Needs env `META_APP_ID` for media upload (already set for Embedded Signup; if absent, DOCUMENT/IMAGE templates
  show "Submit unavailable: server not configured" and text-only ones still work).
- Document token scope requirement (`whatsapp_business_management`) in the vendor onboarding checklist
  (design doc §15).

## 9. Implementation order
1. 5.1 catalogue/header fix + spec table. 2. 5.2 provider + tests. 3. `template-submit.ts` + tests.
4. 5.3 service + lock + audit + tests. 5. 5.5 controllers. 6. 5.4/5.6 resubmit + migration (optional, last).
7. Frontend. 8. Update design doc §14 "NOT built" line + this doc status. 9. Memory note.

## 10. Open items / not in V1
- Resubmit of REJECTED (5.4) if time is short.
- Template deletion/pause from portal.
- Meta webhook for push status (polling stays).
- Category auto-reclassification by Meta (UTILITY -> MARKETING) just surfaces via sync status/category; show category badge.
- `payment_recorded_corrected` catalogue entry (needs approved text).

## Editing the message text (2026-12-30)

Per template, from Settings → WhatsApp. The wording is free; every `{{n}}` of the catalogue entry must stay, exactly once (`checkCustomBody`).

- **Not on WhatsApp yet:** *Edit text* submits that one template with the typed text (`customBody` on `POST .../templates/submit`, exactly one name). "Submit missing" still sends the standard text.
- **Approved / Rejected / Paused:** the text is read live from Meta (`GET .../templates/:name/text`) and saved with `PATCH .../templates/:name` → Meta `POST /{template-id}`. All other components are sent back (media headers get a freshly uploaded sample). Local status becomes `PENDING`, then syncs.
- **Pending / in appeal:** not editable.
- Meta limits (approved): 1 edit per 24 h, 10 per 30 days. Meta does not document whether the old text keeps sending during re-review; the app sends only `APPROVED` templates, so assume messages are skipped until re-approval.
- No migration. Edited text is not stored in our database (audit log keeps before/after). Not yet tried against a real WABA.
