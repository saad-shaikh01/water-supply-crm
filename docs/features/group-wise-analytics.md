# Group / Sub-group wise Analytics — Implementation Plan

**Status:** Phase 1, 2 aur 3 implement ho chuke hain (commit nahi). Tests pass; asli database aur browser me abhi nahi chalaya.
**Page:** `/dashboard/analytics`
**Database migration:** nahi chahiye (`Customer.groupId`, `subGroupId` aur index `[vendorId, groupId, subGroupId]` pehle se hain).

---

## 1. Goal

Jin vendors ne customer grouping on ki hai, wo analytics ko group aur sub-group wise dekh saken, P&L samet. Baaqi vendors ke liye kuch bhi na badle.

---

## 2. Existing vendors disturb na hon (sab se zaroori rule)

| Halat | Screen | Backend |
|---|---|---|
| Grouping OFF | Koi naya filter, card ya column nahi | Group params ignore. Queries aur cache key bilkul purani |
| Grouping ON, lekin koi group nahi bana | Filter nahi dikhta | Same as upar |
| Grouping ON, "All Groups" | Sirf filter dropdown dikhta hai, numbers wahi purane | Queries aur cache key bilkul purani |
| Group select kiya | Scoped view | Scoped queries, alag cache key |

Isko yaqeeni banane ke tareeqe:

1. Ek hi helper scope banata hai. Scope na ho to wo `null` deta hai aur `where` me **kuch add nahi hota**.
2. Cache key me group ka hissa sirf tab judta hai jab scope ho.
3. P&L ka group view **alag endpoint** hai. Maujooda `getProfitLoss` ka hisaab change nahi hota.
4. Grouping OFF wale vendor ke URL me purana `?groupId=` ho to server ignore kare aur frontend param hata de.
5. Tests: grouping OFF par Prisma `where` arguments aur response pehle jaise hon.
6. Customers page ka filter jaisa hai waisa rahe.

Grouping OFF karne par data delete nahi hota; dobara ON karne par filter wapas aa jata hai.

---

## 3. UI / UX

### 3.1 Filter bar

```
[ All Vans v ]  [ All Groups v ]  [ All Sub-groups v ]  [ 1 Dec - 30 Dec ]
```

- Sub-group dropdown sirf tab, jab aisa group chuna ho jis ke sub-groups hon.
- Group options: All Groups, No group, har group. Deleted group `(deleted)` ke saath.
- Sub-group options: All Sub-groups, No sub-group, har sub-group.
- Mobile par filters ek ke neeche ek.
- Group badalne par sub-group reset.
- URL: `?groupId=<id|none>&subGroupId=<id|none>` (refresh aur share par selection rahe).
- `GroupFilters` component dobara use hoga. "No sub-group" ek prop ke peeche, taake Customers page na badle.

### 3.2 Scope banner

Group select hone par filter bar ke neeche:

```
Showing: Group "DHA" > "Phase 5"                                  [Clear]
Company-wide kharche (salary, fuel, office) is view me shamil nahi.
Customers ka aaj wala group use hota hai.
```

Page header ka description bhi group ka naam dikhaye (van ki tarah).

### 3.3 Jo number group-wise nahi ban sakta

Card **chhupa do**. `0` kabhi mat dikhao, wo galat matlab deta hai. Har tab ke end par ek line: "Kuch company-wide cards group view me chhupe hain."

### 3.4 Har tab

| Tab | Group view me dikhega | Chhupega |
|---|---|---|
| Overview | Revenue, direct profit, outstanding, deposits held, avg rate, deliveries, completion, pending bottles, customers, write-offs, top customers | Expenses, gross profit (expense wala), margin, office cash, revenue vs expenses chart ki expense line |
| Financial | Revenue, COGS, cap COGS, direct profit, on-delivery collection, revenue by product / payment type, van-wise sale aur cash, deposits | Expenses, net profit, payroll, discrepancy, office cash, plant aur cap balance, expense category chart, route cash chart |
| Deliveries | Sab kuch | Kuch nahi |
| Customers | Sab kuch | Kuch nahi |
| Staff | Deliveries, completion, bottles, cash per driver (sirf is group ke stops) | Attendance |
| Operations | Damage cases, support tickets | Fleet, reminder batches |
| Profit & Loss | Section 3.5 | Company expense table, handover reconciliation, actual-cost toggle, what-if, Add Expense |

"Direct profit" = revenue − bottle cost − cap cost. Isko "Gross Profit" na kaho, kyunke Overview me wo naam expense wale hisaab ke liye use ho raha hai.

**Cost coverage:** product cost history adhoori ho to warning: "72% bottles ki cost maloom hai". Coverage 0% ho to profit ki jagah `—` aur "Product cost add karein".

### 3.5 P&L group view

```
[<]  December 2026  [>]        [ Group v ] [ Sub-group v ]

 Sale        Bottles sold      Received      Direct profit

 Sale                               ₨ 300,000
 − Plant + caps cost                ₨  90,000
 = Direct profit                    ₨ 210,000
 − Shared expenses (30% share)      ₨  60,000   [Estimated]
 = Estimated net profit             ₨ 150,000   [Estimated]
```
(Farzi numbers.)

- "Estimated" badge ke saath tooltip: "Company ke shared kharche bottles ke hisaab se baante gaye hain."
- Received par click: payments drawer, sirf us group ki.

### 3.6 Group comparison table

P&L tab me, sirf grouping wale vendors ke liye:

| Group | Customers | Bottles | Sale | Received | Direct profit | Share | Est. net |
|---|---|---|---|---|---|---|---|
| > DHA | | | | | | | |
| > Gulshan | | | | | | | |
| No group | | | | | | | |
| **Total** | | | | | | | |

Row kholne par sub-groups (aur "No sub-group"). Row par click karne se wahi group filter lag jata hai. Mobile par horizontal scroll.

### 3.7 States

- Loading: maujooda skeletons.
- Group me data nahi: "Is period me is group ki koi delivery nahi."
- Ghalat ya doosre vendor ka group id: error toast aur filter clear.
- Jo tab abhi support nahi karta (Phase 1 me Staff, Operations, P&L): saaf likho "Group filter is tab par abhi lagu nahi".

### 3.8 Export

CSV/PDF ke file name aur header me group ka naam. Group view me Financial export se expense aur profit columns nikal jayein.

---

## 4. Logic (backend)

Paths `apps/api-backend/src/app/modules/analytics/` ke andar.

### 4.1 Scope helper (nayi file `group-scope.ts`)

```ts
resolveGroupScope(prisma, vendorId, groupId?, subGroupId?): Promise<GroupScope | null>
// GroupScope = { customerWhere: { groupId?, subGroupId? }, cacheKey: string }
```

- Grouping OFF ya dono param khali: `null`.
- `none`: `groupId: null` / `subGroupId: null`.
- Id is vendor ki honi chahiye, sub-group usi group ka. Deleted allowed (history dekhne ke liye).
- Sub-group bina group ke: 400.

Van aur group dono hon to customer filter merge hoga (AND).

### 4.2 API

| Endpoint | Change |
|---|---|
| `GET /analytics/group-options` | Naya. `{ enabled, groups[] }`. Permission `analytics:view` |
| `GET /analytics/financial, deliveries, customers, staff, operations` | Optional `groupId`, `subGroupId` |
| `GET /analytics/profit-loss` | **Koi change nahi** |
| `GET /analytics/profit-loss/by-group?month=` | Naya. Saare groups aur sub-groups ek response me |
| `GET /analytics/profit-loss/payments` | Optional `groupId`, `subGroupId` |

`group-options` alag is liye ke maujooda `/customer-groups` `customers:view` maangta hai, jo har analytics user ke paas zaroori nahi.

### 4.3 Query map (`analytics.service.ts`)

| Data | Filter |
|---|---|
| Transaction (delivery, payment, write-off) | `customer: { is: scope }` |
| DailySheetItem | `customer: scope` |
| Customer, deposits, bottle wallet | customer scope (van scope ke saath merge) |
| DeliveryIssue | `dailySheetItem: { customer: scope }` |
| DamageCase, CustomerTicket | `customer: scope` |
| AuditLog (deactivations) | scoped customer ids (aaj sirf van ke liye hoti hain) |
| Expense, payroll, discrepancy, office cash, plant/cap balance, fleet, attendance | Group view me query hi na chalao, field `null` |

Response me `scoped: true` ho taake frontend ko pata chale kya chhupana hai.

**Collection rate:** sheet ka `cashExpected` van ke kharche kaat kar banta hai, group me nahi toota. Group view me:
`on-delivery collection = CASH customers se mili raqam ÷ unka bill`, alag label ke saath. Monthly customers baad me pay karte hain, is liye shamil nahi.

### 4.4 P&L by group (nayi file `group-profit-loss.service.ts`)

Har segment (group, sub-group, No group) ke liye, ek hi set of queries se:

```
sale        = DELIVERY transactions (sheet date month me)
bottles     = filledDropped − filledReceived
received    = PAYMENT transactions (createdAt month me)
directCost  = Σ filledDropped × us tareekh ki ProductCost (BOTTLE + CAP)
shared      = company totalExpenses − plant aur caps ki paid categories
share       = max(bottles, 0) ÷ Σ max(bottles, 0) sab segments ka
directProfit = sale − directCost
estimatedNet = directProfit − shared × share
```

- Plant aur caps ko `shared` se nikalna zaroori hai, warna cost do dafa katega.
- Company ke bottles 0 hon: `share` aur `estimatedNet` = `—`.
- Sale, bottles aur received ka total company P&L ke barabar hona chahiye.
- Estimated net ka total company ke cash-basis profit se **alag** ho sakta hai, kyunke company P&L plant ko "jo pay kiya" par leti hai. Table ke neeche ye farq ek line me dikhayein: "Plant/caps: paid X, delivered bottles ki cost Y".

### 4.5 Cache

Key ke end me `:g:<groupId>:<subGroupId>` sirf scope hone par. TTL wahi (60-120s). Customer ka group badalne par 2 minute tak purana number dikh sakta hai.

---

## 5. Frontend changes

Paths `apps/vendor-dashboard/src/` ke andar.

| File | Kaam |
|---|---|
| `app/dashboard/analytics/page.tsx` | Params, filter (P&L tab par bhi), banner |
| `features/customer-groups/components/group-filters.tsx` | `allowNoSubGroup` aur options prop (default behaviour same) |
| `features/analytics/api` + `hooks` | Params, naye hooks, query keys |
| Tab components | `scoped` hone par cards chhupana, null-safe |
| `profit-loss-tab.tsx` | Comparison table, group view (alag components me) |
| `export-section.tsx` | Group label, columns |

---

## 6. Phases

1. **Phase 1:** scope helper, group-options, filter, banner; Financial, Overview, Deliveries, Customers; export.
2. **Phase 2:** P&L by-group, comparison table, payments drawer filter.
3. **Phase 3:** Staff aur Operations.

Har phase alag deploy ho sakta hai. Pehle backend, phir frontend.

---

## 7. Testing

**Automated**
- Grouping OFF: `where` args aur response pehle jaise, chahe `groupId` bheja ho.
- Doosre vendor ka group id reject.
- Van + group dono saath.
- Sab groups + No group = company total (revenue, bottles, received).
- Sub-groups + No sub-group = group total.
- P&L: shares ka jama 100%, zero bottles, negative bottles, cost coverage 0%.

**Manual**
- Grouping OFF wale vendor se login: analytics bilkul pehle jaisa.
- Grouping ON vendor: har tab, mobile, export, refresh par selection.
- `analytics:view` wala role jis ke paas `customers:view` nahi.

---

## 8. Known limitations

- Purana data customer ke **aaj wale** group me dikhta hai. History fix karni ho to alag kaam: delivery par group save karna (migration), aur wo aage ke data par hi sahi hoga.
- Shared kharche andaza hain; asal route cost alag ho sakta hai.
- Group view P&L cash basis par hai. Salary late pay hui ho to us month ka estimate upar neeche hoga.

---

## 9. Owner ke decisions (default likha hai)

| # | Sawal | Default |
|---|---|---|
| 1 | Shared kharche kis hisaab se baanten? | Bottles (doosra option: sale amount) |
| 2 | Estimated net profit dikhana hai? | Haan, "Estimated" badge ke saath |
| 3 | Aaj wala group kaafi hai? | Haan |
| 4 | Group view me actual-cost toggle chahiye? | Abhi nahi |

---

## 10. Implementation notes (code parhte waqt mile)

- `analytics.service.ts` `getFinancial`: `depositCustomerScope` `customerVanScope` ki keys se banta hai. Group scope merge karte waqt isko bhi shamil karo.
- `getCustomers`: `vanCustomerIds` sirf `vanId` par banta hai aur audit log aur write-off query dono use karti hain. Group scope par bhi banana hoga.
- `getDeliveries`: `openIssues`/`resolvedIssues` me van aur group dono `dailySheetItem` ke andar merge karo, warna ek filter doosre ko overwrite karega.
- `getFinancial` ka `revenueByRoute` sheet ke `cashCollected` se banta hai, revenue se nahi.
- Plant/caps paid categories: `profit-loss.util.ts` ka `ADJUSTMENT_CATEGORY_KEYS.PLANT` aur `.CAPS`.
- Product cost lookup ki copies `analytics.service.ts` aur `van-cash-ledger/supplier-bill.service.ts` (`buildCostLookup`) me hain; nayi copy mat banao.
- Frontend `ProfitLossTab` month `plMonth` URL param me rakhta hai; `ExportSection` sirf financial, deliveries, customers, staff handle karta hai.
- Maujooda tests: `analytics.service.spec.ts`, `profit-loss.service.spec.ts`, `profit-loss.util.spec.ts`. Change se pehle chala kar baseline lo.
