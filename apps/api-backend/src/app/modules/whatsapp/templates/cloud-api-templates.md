# WhatsApp Cloud API — Message Templates (Submit-Ready)

Yeh saari templates **WhatsApp Business Cloud API** ke liye hain. Marketing/Meta setup wale banda inhe
`business.facebook.com → WhatsApp Manager → Message Templates → Create Template` se submit kare.

## Submit karte waqt ke rules (IMPORTANT)

- **Category:** SAB templates **UTILITY** rakhna. (Marketing NAHI — warna 5x mehenga + strict review.)
- **Language:** English (`en`) — text Roman Urdu hai lekin Latin script hai, iska Meta locale `en` hi hai.
- **Variables:** `{{1}}`, `{{2}}`… sequential. Har variable ka **sample value** dena (Meta review ke liye maangta hai — neeche diye hain).
- Emoji (✅ 💰 🫙 📅 🚚 💬 📋 ❌ ⚠️ 💚 📊 🔵 📆) allowed hain — as-is copy karo.
- Body ke **line breaks** exactly waise hi rakho (UI mein Enter dabao).
- Template body ka text **approve hone ke baad FIXED** — sirf `{{variables}}` badalte hain.

---

## PDF wali templates (Header = Document)

> In do (aur inke variants) mein **Header type: Document** select karna hai. Sample document ke liye koi bhi
> dummy PDF upload kar dena — asli PDF runtime pe code attach karega.

### 1. `delivery_receipt`  — Delivery ho gayi (PDF receipt ke saath)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Replaces:** delivery receipt caption (`notification.processor.ts`)
- **Body (new template in review on Meta):**
```
Assalamu Alaikum, {{1}},

Your Delivery Receipt is attached for your records.

Customer Code: {{2}}
Delivery Date: {{3}}
Delivery Status: Successfully Delivered

Thank you for choosing Blue Ice.

We appreciate your continued trust and business.

Blue Ice Purified Drinking Water
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = delivery date
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `L0042`, `{{3}}` = `31 July 2026`

---

### 2. `monthly_statement`  — Statement / invoice, balance DUE (PDF ke saath)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Replaces:** `balanceReminderWithAttachedStatement`
- **Body (as updated on Meta — confirmed 2026-09-25; 3 params):**
```
Assalamu Alaikum, *{{1}}*,

Your monthly invoice is attached for your review.

Customer Code: *{{2}}*
Outstanding Balance: Rs. *{{3}}*

Kindly arrange payment at your earliest convenience.

Thank you for your continued trust in *Blue Ice*.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = outstanding balance
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `L0042`, `{{3}}` = `1500.00`

---

### 3. `monthly_statement_advance`  — Statement, ADVANCE credit hai (PDF ke saath)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Replaces:** `statementWithClearBalance` (jab balance < 0)
- **Body:**
```
Assalamu Alaikum, {{1}}

Please find your {{2}} statement attached.

There is no outstanding balance on your account.
You have an advance credit of Rs. {{3}}.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = month (e.g. June 2026) · `{{3}}` = advance amount
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `June 2026`, `{{3}}` = `500.00`

---

### 4. `monthly_statement_clear`  — Statement, balance ZERO / all clear (PDF ke saath)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Replaces:** `statementWithClearBalance` (jab balance = 0)
- **Body:**
```
Assalamu Alaikum, {{1}}

Please find your {{2}} statement attached.

There is no outstanding balance on your account — it is all clear.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = month
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `June 2026`

---

### 4b. `monthly_statement_neutral`  — Statement ONLY, no payment ask (PDF ke saath)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Wired:** balance-reminder "Statement only" send mode (`sendKind=statement_only`). Pure monthly
  statement — sent to every selected customer regardless of balance, with **no** balance / payment /
  overdue wording. No plain-text fallback: if the PDF cannot be generated the customer is skipped
  (`skipped-pdf-failed`).
- **Body:**
```
Assalamu Alaikum, {{1}}

Please find your {{2}} statement attached for your records.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = month (e.g. September 2026)
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `September 2026`

---

## Text-only templates (no header)

### 5. `payment_received`  — Payment receive hui
- **Category:** UTILITY · **Language:** English · **Header:** Text — `Payment Received`
- **Replaces:** `paymentReceived` — wired in `payment.service.ts` (`approvePayment` + `handlePaymobWebhook`) via `notifications.queueWhatsAppTemplate(... CloudTemplateNames.PAYMENT_RECEIVED ...)`
- **Body (as actually approved on Meta — confirmed 2026-09-09):**
```
Assalamu Alaikum {{1}}!

Your payment has been received successfully.

💰 Amount Received: Rs. {{2}}
📊 Remaining Balance: Rs. {{3}}

Thank you for choosing Blue Ice. We appreciate your business!
```
- **Variables:** `{{1}}` = name · `{{2}}` = amount received · `{{3}}` = remaining balance
- **Sample:** `jhon`, `2000`, `200`

---

### 6. `balance_reminder`  — Balance reminder (text only, no PDF)
- **Category:** UTILITY · **Language:** English
- **Replaces:** `balanceReminder`
- **Body:**
```
Assalamu Alaikum, {{1}}

This is a friendly reminder about your outstanding balance of Rs. {{2}}.

We would appreciate your prompt payment.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = name · `{{2}}` = balance
- **Sample:** `Ahmed`, `1500.00`

---

### 6b. `payment_overdue_warning`  — Balance still pending after a statement (Header = Document: the statement PDF)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF) — `sendWarning` always attaches the statement; Meta rejects a send without it (#132012)
- **Wired:** balance-reminder "Overdue warning" send mode (`sendKind=warning`). Sent only to customers
  who already received a monthly statement this cycle, still owe ≥ the vendor's `warningMinBalance`,
  and were not warned yet this month. Deliberately factual (UTILITY) wording — a service-continuity
  notice, not a marketing "pay or lose service" message.
- **Body (as actually approved on Meta — confirmed 2026-09-18; 6 params, order matters or Graph error 132000):**
```
Assalamu Alaikum, *{{1}}*

Customer Code: *{{2}}*

This is a reminder that your account has an outstanding balance of Rs. *{{3}}* which is still pending.

Invoice Amount: Rs. *{{4}}*
Payment Received: Rs. *{{5}}*
Total Current Balance Rs. *{{6}}*

To avoid any interruption to your scheduled deliveries, please clear the outstanding amount at your earliest convenience.

Thank you for your prompt attention and continued trust in *Blue Ice*.
```
- **Variables** (computed by `BalanceReminderService.warningFigures()`, all measured from when the statement was issued):
  `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = outstanding = invoice − payments (≥ 0) ·
  `{{4}}` = invoice amount (balance at statement month end = the statement's "Bill Amount") ·
  `{{5}}` = payments received since (net PAYMENT/COLLECTION) · `{{6}}` = LIVE total balance
- **Sample:** `Ahmed`, `L0042`, `1200.00`, `2000.00`, `800.00`, `1500.00`

---

### 7. `balance_clear_advance`  — Koi balance nahi, advance credit hai
- **Category:** UTILITY · **Language:** English
- **Replaces:** `balanceClear` (jab balance < 0)
- **Body:**
```
Assalamu Alaikum, {{1}}

There is no outstanding balance on your account.
You have an advance credit of Rs. {{2}}.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = name · `{{2}}` = advance amount
- **Sample:** `Ahmed`, `500.00`

---

### 8. `balance_clear`  — Account all clear, koi balance nahi
- **Category:** UTILITY · **Language:** English
- **Replaces:** `balanceClear` (jab balance = 0)
- **Body:**
```
Assalamu Alaikum, {{1}}

Your account is all clear — there is no outstanding balance.

Thank you for choosing Blue Ice.
```
- **Variables:** `{{1}}` = name
- **Sample:** `Ahmed`

---

### 9. `order_approved`  — Order approve ho gaya
- **Category:** UTILITY · **Language:** English
- **Replaces:** `orderApproved`
- **Body:**
```
Assalam o Alaikum {{1}}! ✅

Aapka order approve ho gaya:
🔵 Product: {{2}}
🫙 Quantity: {{3}}

Hum jald delivery karenge. Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = product · `{{3}}` = quantity
- **Sample:** `Ahmed`, `19L Bottle`, `2`

---

### 10. `order_rejected`  — Order reject ho gaya
- **Category:** UTILITY · **Language:** English
- **Replaces:** `orderRejected`
- **Note:** original mein reason optional tha; template mein reason **hamesha** bhejenge (code khaali hone pe `-` pass karega).
- **Body:**
```
Assalam o Alaikum {{1}},

Afsos! Aapka order reject ho gaya:
🔵 Product: {{2}}
❌ Reason: {{3}}

Koi sawaal ho toh support se rabta karein.
```
- **Variables:** `{{1}}` = name · `{{2}}` = product · `{{3}}` = reason
- **Sample:** `Ahmed`, `19L Bottle`, `Out of stock`

---

### 11. `order_planned`  — Order plan ho gaya
- **Category:** UTILITY · **Language:** English
- **Replaces:** `orderPlanned`
- **Body:**
```
Assalam o Alaikum {{1}}! 📅

Aapka order plan ho gaya:
🔵 Product: {{2}}
🫙 Quantity: {{3}}
📆 Delivery Date: {{4}}

Hum waqt par aayenge. Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = product · `{{3}}` = quantity · `{{4}}` = delivery date
- **Sample:** `Ahmed`, `19L Bottle`, `2`, `08 July 2026`

---

### 12. `order_dispatched`  — Order aaj deliver ho raha hai
- **Category:** UTILITY · **Language:** English
- **Replaces:** `orderDispatched`
- **Body:**
```
Assalam o Alaikum {{1}}! 🚚

Aapka order aaj deliver ho raha hai:
🔵 Product: {{2}}
🫙 Quantity: {{3}}

Driver raaste mein hai. Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = product · `{{3}}` = quantity
- **Sample:** `Ahmed`, `19L Bottle`, `2`

---

### 13. `ticket_replied`  — Support ticket ka jawab aaya
- **Category:** UTILITY · **Language:** English
- **Replaces:** `ticketReplied`
- **Body:**
```
Assalam o Alaikum {{1}}! 💬

Aapke ticket ka jawab aa gaya:
📋 Subject: {{2}}

Portal mein check karein. Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = ticket subject
- **Sample:** `Ahmed`, `Delivery late`

---

## Optional (agar yeh flows use hote hain to submit karo)

### 14. `delivery_scheduled`  — Delivery schedule hui
- **Category:** UTILITY · **Language:** English
- **Replaces:** `deliveryScheduled`
- **Body:**
```
Assalam o Alaikum {{1}}! 📅

Aapki delivery schedule hui hai:
📆 Date: {{2}}

Driver aapke ghar aayega. Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = date
- **Sample:** `Ahmed`, `08 July 2026`

---

### 15. `delivery_corrected`  — Delivery mein ghalti correct ki (text only)
- **Category:** UTILITY · **Language:** English
- **Replaces:** `deliveryCorrected`
- **Wired:** `daily-sheet.service.ts` `submitDelivery()` COMPLETED branch, **correction only** (`isCorrection = !!item.whatsappSentAt`) → `notifications.queueWhatsAppTemplate(... CloudTemplateNames.DELIVERY_CORRECTED ...)` → job `SEND_WHATSAPP_TEMPLATE`. Sent right before the re-sent PDF receipt so the customer knows why a second receipt is arriving. Gated by `NotificationType.DELIVERY_RECEIPT`.
- **Body (as updated on Meta — confirmed 2026-09-25; 6 params, order matters):**
```
Assalamu Alaikum, *{{1}}*,

Your previous delivery entry has been updated following a correction to the original record.

Please refer to the attached receipt as the latest and accurate version and disregard the previous one.

✅ *Corrected Details*:
🫙 Delivered: {{2}} bottles
🫙 Empty :  {{4}} bottles
💰 Cash Collected: Rs. {{3}}

Customer Code: *{{5}}*
Delivery Date: *{{6}}*
Status: Revised Delivery Record

We apologize for the oversight and appreciate your understanding.

Thank you for choosing Blue Ice. We value your business!
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = delivered qty · `{{3}}` = cash collected · `{{4}}` = empty received qty · `{{5}}` = customer code · `{{6}}` = delivery date
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `2`, `{{3}}` = `500`, `{{4}}` = `2`, `{{5}}` = `L0042`, `{{6}}` = `31 July 2026`

---

### 16. `delivery_completed`  — Delivery complete (text only, agar PDF ke bina bhi bhejte ho)
- **Category:** UTILITY · **Language:** English
- **Replaces:** `deliveryCompleted`
- **Body:**
```
Assalam o Alaikum {{1}}! ✅

Aapki delivery complete hui:
🔵 Product: {{2}}
🫙 Quantity: {{3}} bottles
💰 Cash Collected: Rs. {{4}}

Shukriya!
```
- **Variables:** `{{1}}` = name · `{{2}}` = product · `{{3}}` = quantity · `{{4}}` = cash collected
- **Sample:** `Ahmed`, `19L Bottle`, `2`, `500`

---

### 17. `delivery_unsuccessful`  — Delivery attempt fail hui (text only, koi PDF nahi)
- **Category:** UTILITY · **Language:** English
- **Wired:** `daily-sheet.service.ts` `submitDelivery()` failure branch (status `NOT_AVAILABLE` / `RESCHEDULED` only; `CANCELLED` excluded) → `notification.service.ts#queueWhatsAppDeliveryFailure` → `notification.processor.ts` (`SEND_WHATSAPP_DELIVERY_FAILURE` job). Used when the driver did **not** attach a photo. Gated by `NotificationType.DELIVERY_FAILED` on the vendor's Notification Controls page.
- **Body:**
```
Hi {{1}}, we visited today but your delivery ({{2}}) could not be completed.

Reason: {{3}}

We'll try again on your next scheduled delivery day.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = reason
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `L0042`, `{{3}}` = `You were not available at the time of delivery`
- **Reason text (`{{3}}`) mapping** — resolved server-side (`DailySheetService.FAILURE_REASON_TEXT`) from `DailySheetItem.failureCategory`, never the raw enum:

  | `failureCategory` | Text sent as `{{3}}` |
  |---|---|
  | `CUSTOMER_NOT_HOME` | You were not available at the time of delivery |
  | `CUSTOMER_NOT_ANSWERING` | We could not reach you by phone |
  | `CUSTOMER_SELF_PICKUP` | Self-pickup was arranged instead |
  | `VAN_BREAKDOWN` | Van breakdown / technical issue |
  | `ACCESS_ISSUE` | Unable to access your location (gate/security) |
  | `CUSTOMER_REFUSED` | Delivery was declined |
  | `WEATHER` | Weather conditions prevented delivery |
  | `OTHER` / none | Driver's free-text `reason` if provided, else "Unable to complete delivery" |

---

### 19. `delivery_unsuccessful_photo`  — Delivery attempt fail hui, driver ne photo li (Header = Image)
- **Category:** UTILITY · **Language:** English · **Header:** Image
- **Wired:** same failure branch as #17 — used instead of it whenever the driver captured a photo
  (`DailySheetItem.photoKey` is set). Runtime signs a short-lived Wasabi URL for the photo and passes it
  as the header's image `link` — no separate media upload step. Sample image ke liye koi bhi dummy photo
  upload kar dena Meta review ke liye — asli photo runtime pe link se attach hoga.
- **Body:** same text as #17 (identical `{{1}}`/`{{2}}`/`{{3}}`) — only the header differs.
```
Hi {{1}}, we visited today but your delivery ({{2}}) could not be completed.

Reason: {{3}}

We'll try again on your next scheduled delivery day.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = reason
- **Sample:** `{{1}}` = `Ahmed`, `{{2}}` = `L0042`, `{{3}}` = `You were not available at the time of delivery`

---

### 20. `fleet_document_expiry`  — Vehicle document expiring/expired (text only, internal recipients)
- **Category:** UTILITY · **Language:** English
- **Wired:** `FleetNotificationService.sweepDocumentExpiries()` (existing nightly 00:15 sweep, plan doc §7.10/§13) — sent to the vendor's `FleetAlertRecipient` list (owner-requested 2026-09-29), alongside the in-app/FCM alert already sent to `VENDOR_ADMIN`/`STAFF`. Same 7-day re-notify cadence as the in-app alert (`DOCUMENT_RENOTIFY_DAYS`).
- **Body:**
```
Assalamu Alaikum,

⚠️ Vehicle *{{1}}* ka *{{2}}* {{3}}.

Expiry Date: *{{4}}*

Waqt par renew karwa lein taake koi rukawat na aaye.
```
- **Variables:** `{{1}}` = vehicle plate number · `{{2}}` = document type label (e.g. Fitness Certificate, Route Permit) · `{{3}}` = status phrase, computed server-side (`documentExpiryPhrase()`): `"X din mein expire ho raha hai"` or `"X din pehle expire ho chuka hai"` · `{{4}}` = expiry date (e.g. `31 Dec 2026`)
- **Sample:** `{{1}}` = `KY-1874`, `{{2}}` = `Fitness Certificate`, `{{3}}` = `5 din mein expire ho raha hai`, `{{4}}` = `31 Dec 2026`

---

### 21. `fleet_maintenance_due`  — Vehicle maintenance due/overdue (text only, internal recipients)
- **Category:** UTILITY · **Language:** English
- **Wired:** `FleetNotificationService.sweepMaintenanceDue()` (existing nightly 00:15 sweep) — sent to the vendor's `FleetAlertRecipient` list (owner-requested 2026-09-29), alongside the in-app/FCM alert already sent to `VENDOR_ADMIN`/`STAFF`. Same 3-day re-notify cadence as the in-app alert (`MAINTENANCE_RENOTIFY_DAYS`).
- **Body:**
```
Assalamu Alaikum,

🔧 Vehicle *{{1}}* ka *{{2}}* service {{3}}.

Kindly jald workshop schedule karwa lein.
```
- **Variables:** `{{1}}` = vehicle plate number · `{{2}}` = maintenance category label (e.g. Engine Oil, Brake Pads) · `{{3}}` = status phrase, computed server-side (`maintenanceDuePhrase()`): `"X km mein due hai"` / `"X km se overdue hai"` / `"X din mein due hai"` / `"X din se overdue hai"`
- **Sample:** `{{1}}` = `KY-1874`, `{{2}}` = `Engine Oil`, `{{3}}` = `120 km se overdue hai`

---

### 18. `payment_recorded`  — Manual payment record confirmation (text only)
- **Category:** UTILITY · **Language:** English
- **Wired:** `transaction.controller.ts` `recordPayment()` (dashboard manual payment record) →
  `notifications.queueWhatsAppTemplate(... CloudTemplateNames.PAYMENT_RECORDED ...)`.
- **✅ Approved on Meta** (confirmed 2026-09-18) — **4 variables**.
- **Body (as actually approved on Meta):**
```
Assalamu Alaikum, *{{1}}*,

Customer Code: *{{2}}*

We are pleased to confirm that your payment of Rs.*{{3}}* has been received successfully.

Current Balance Rs. *{{4}}*

Thank you for your prompt payment and for choosing *Blue Ice*.

We truly appreciate your continued trust and support.
```
- **Variables:** `{{1}}` = customer name · `{{2}}` = customer code · `{{3}}` = amount just paid · `{{4}}` = current balance
- **Sample:** `{{1}}` = `Sharjeel`, `{{2}}` = `H1021`, `{{3}}` = `1000`, `{{4}}` = `1000`

---

### 22. `salary_slip`  — Employee salary slip (PDF ke saath, internal staff recipient)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Wired:** `PayrollSlipProcessor` (Monthly Payroll → "Send slips") — one message per employee, PDF slip attached, sent with a randomized 5–12s gap. **Meta par approve karwana baqi hai** — jab tak approve na ho, slip send FAILED log hoga (Graph API 132001), koi message nahi jata.
- **Body (3 params):**
```
Assalamu Alaikum, *{{1}}*,

Your salary slip for *{{2}}* is attached for your review.

Net payable: Rs. *{{3}}*

For any query, please contact the office.

Thank you for your hard work at *Blue Ice*.
```
- **Variables:** `{{1}}` = employee name · `{{2}}` = payroll period label (e.g. `2026-09`) · `{{3}}` = final payable, plain number with thousands separators (e.g. `45,000`)
- **Sample:** `{{1}}` = `Ali Raza`, `{{2}}` = `2026-09`, `{{3}}` = `45,000`

---

### 23. `salary_receipt`  — Employee salary receipt (chhoti A5 PDF, internal staff recipient)
- **Category:** UTILITY · **Language:** English · **Header:** Document (PDF)
- **Wired:** `PayrollSlipProcessor` (Monthly Payroll → "Send slips" → Receipt) — salary slip ke saath ya akele bheji ja sakti hai; alag message hoti hai (WhatsApp ek template mein sirf ek PDF allow karta hai). **Meta par approve karwana baqi hai.**
- **Body (3 params):**
```
Assalamu Alaikum, *{{1}}*,

Your salary receipt for *{{2}}* is attached.

Final payable: Rs. *{{3}}*

For any query, please contact the office.

Thank you for your hard work at *Blue Ice*.
```
- **Variables:** `{{1}}` = employee name · `{{2}}` = payroll period label (e.g. `2026-09`) · `{{3}}` = final payable (e.g. `45,000`)
- **Sample:** `{{1}}` = `Ali Raza`, `{{2}}` = `2026-09`, `{{3}}` = `45,000`

---

## Summary — kaunsi templates zaroori vs optional

| # | Template | Zaroori? |
|---|---|---|
| 1 | `delivery_receipt` (PDF) | ✅ Core |
| 2 | `monthly_statement` (PDF) | ✅ Core |
| 3 | `monthly_statement_advance` (PDF) | ✅ |
| 4 | `monthly_statement_clear` (PDF) | ✅ |
| 5 | `payment_received` | ✅ |
| 6 | `balance_reminder` | ✅ |
| 7 | `balance_clear_advance` | ✅ |
| 8 | `balance_clear` | ✅ |
| 9 | `order_approved` | ✅ |
| 10 | `order_rejected` | ✅ |
| 11 | `order_planned` | ✅ |
| 12 | `order_dispatched` | ✅ |
| 13 | `ticket_replied` | ✅ |
| 14 | `delivery_scheduled` | ⚪ Optional |
| 15 | `delivery_corrected` | ✅ Approved on Meta |
| 16 | `delivery_completed` | ⚪ Optional |
| 17 | `delivery_unsuccessful` | ✅ Code wired — submit for Meta approval |
| 18 | `payment_recorded` | ✅ Approved on Meta |
| 19 | `delivery_unsuccessful_photo` | ✅ Code wired — submit for Meta approval |
| 20 | `fleet_document_expiry` | ✅ Code wired — submit for Meta approval |
| 21 | `fleet_maintenance_due` | ✅ Code wired — submit for Meta approval |
| 22 | `salary_slip` (PDF) | ✅ Code wired — submit for Meta approval |
| 23 | `salary_receipt` (PDF) | ✅ Code wired — submit for Meta approval |

> **Go-live se pehle #1–#13 approve hone chahiye.** Jab tak approve na ho, un notifications ke messages nahi jaayenge.
> `delivery_unsuccessful` (#17) aur `delivery_unsuccessful_photo` (#19) dono submit kar dena — backend code
> dono ke liye ready hai (photo attach hui to #19 use hoga, warna #17), sirf Meta approval ka wait hai.
> Jab tak dono approve na hon, delivery-failure notice queue hoga lekin Graph API error ke saath fail hoga
> (harmless — sirf log mein dikhega, customer ko kuch nahi jaata).
