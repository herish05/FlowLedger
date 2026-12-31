# Market, positioning and launch plan

Written 31 December 2026. Prices change: check them again before deciding anything that depends on them.
"Checked" means read on the company's own page. Everything else is marked.

## 1. The market in short

The problem is already being solved, by large free apps. We cannot win by being "a digital khata".

| Product | What it sells | Price | Source quality |
|---|---|---|---|
| OkCredit | Khata with reminders; 11 languages including Punjabi | Free with ads; ₹30, ₹75 and ₹99 for 30 days | Checked |
| Khatabook | Free khata; earns mainly from lending and services. FY24 revenue ₹102.7 crore, loss ₹116 crore | Not found | Press; website could not be read |
| myBillBook | GST billing | ₹3,490 to ₹3,990 a year | Checked |
| Vyapar | Billing, strong on desktop and offline | About ₹700 a year (mobile) to ₹4,100–4,800 (desktop) | Reviews, which disagree |

What this tells us:

1. **Free khata is the entry ticket.** Charging for basic udhaar will not work.
2. **The free apps are paid for by ads and lending.** Khatabook's privacy policy (dated 2020) says it uploads the phone's contacts and may use phone numbers for marketing without further consent. OkCredit's free plan shows ads and it sells "View Defaulters".
3. **None of the pages we could read says the customer can confirm or dispute an entry.** That is our opening. It must be checked by installing the apps, not only by reading their sites.
4. OkCredit estimates that 25–40% of a shop's transactions are on credit. It is a vendor's own number, from 2021.

## 2. What we stand for

> **The khata both sides trust.** The customer sees the same page as the shop, confirms it, and can say "this is wrong".

| Promise | Why others find it hard to copy | State |
|---|---|---|
| Two-sided record: confirm by link, QR or portal; questions and disputes on each entry | Their product and income are built around the shop alone | Built |
| No ads, no loan selling, no contact upload | It is how they earn | Built; must be put in writing |
| Mistakes can be fixed and the history stays visible | Simple apps let entries be edited or deleted | Built |
| The shop sends reminders from its own WhatsApp; only to customers who agreed | — | Built |
| Speaking an entry in Punjabi or Hindi | Easy to copy, hard to do well | Built; needs testing with real voices |
| Works without internet | Vyapar has it on desktop | **Not built** |

**First customers:** kirana, medical and milk shops in one Punjab city, 30–200 credit customers each. Go shop to shop. Every confirmation link shows a new person the product, so growth is measured by links opened, not by installs.

## 3. Price to test (an assumption, not a decision)

- **Free:** unlimited udhaar, payments, customer links, own-WhatsApp reminders, one user. No ads.
- **Pro, about ₹99 a month or ₹999 a year:** staff logins, GST invoices, statements, reports, supplier dues, automatic messages.

The plans now in the app (₹499, ₹1,499 and ₹3,999, set earlier without research) are 5 to 40 times what OkCredit charges and must change before launch.

Automatic WhatsApp reminders cost about ₹0.12–0.15 each before GST (provider sites; the official rate card was not readable), so 200 a month costs a shop about ₹30. SMS also needs DLT registration; one provider quotes ₹5,900 at Jio.

## 4. Rules that shape the product

- **DPDP Rules 2025:** most duties (notice, consent, people's rights, breach reporting) apply from about 13 May 2027. We already record consent, export and erase data. Missing: a privacy notice, terms, and a breach procedure.
- **TrustScore across shops:** sharing repayment history between businesses may fall under the credit information law (CICRA 2005). We found no clear answer. **Keep cross-shop sharing switched off until a lawyer has answered in writing.** Within one shop it is only that shop's own records.
- **GST:** the invoice formats need a review by a chartered accountant before shops rely on them.

## 5. Plan

### Before the first real shop
| Work | State |
|---|---|
| No double entries when the network drops | Done |
| Undo payments, give discounts, return advances | Done |
| Never claim a message was sent when it was not | Done |
| Nightly backup, database time limits, content security policy | Done |
| Sign in with a phone number (now email only) | To do; needs SMS |
| Working without internet, installable on the phone | To do |
| Bring the old khata in one go (paste or CSV, with balances) | To do |
| Privacy notice, terms, help page in three languages | To do; a lawyer must read the first two |
| Remaining English words in the Hindi and Punjabi screens | To do |
| Lighter pages for cheap phones (now 230–450 kB of script per page) | To do |
| Independent security test | To do |

### With 10–20 pilot shops (4–6 weeks)
Watch, do not guess:
- Time to record an udhaar: target under 10 seconds.
- Shops still recording on day 14: target 60%.
- Entries the customer confirmed: target 30%.
- Money collected within 7 days of a reminder.

If customers do not open or confirm links, the main idea is wrong, and we should find that out here, cheaply.

### After the pilot
Automatic WhatsApp, a real payment gateway, subscriptions, staff invitations. Lending is not in the plan: it needs a licensed partner and would work against the promise in section 2.

## 6. What only the owner can do

1. Talk to 10 shopkeepers before more features are added.
2. Open accounts: domain, server, email (SMTP), then SMS with DLT and WhatsApp Business.
3. Ask a lawyer about TrustScore, terms and privacy; ask a CA about invoices.
4. Check that the name "FlowLedger" is free as a trademark and app name. Shopkeepers may find a Hindi or Punjabi name easier.

## Sources

- OkCredit [pricing](https://okcredit.in/pricing), [product summary](https://okcredit.in/llms.txt), [annual report 2021](https://okcredit.in/assets/OkCredit_Annual_Report_2021.pdf)
- [myBillBook pricing](https://mybillbook.in/pricing-plans); Vyapar prices from [Freedom251](https://freedom251.com/apps/vyapar/) and [eChai](https://echai.ventures/startingup/r/vyapar-plans-and-pricing--t5-su-tools-money-r003)
- Khatabook [FY24 figures](https://www.indianstartuptimes.com/?p=24718), [privacy policy](https://khatabook.com/en/privacy/)
- [DPDP Rules timeline](https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/)
- WhatsApp [pricing model](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing); rates from [MyOperator](https://myoperator.com/blog/whatsapp-business-api-pricing-india-2026) and [AiSensy](https://m.aisensy.com/blog/whatsapp-pricing-update-october-2026/)
- [DLT registration charges](https://crm.smsgatewayhub.com/knowledge-base/article/dlt-registration-charges-cost-breakdown-in-india)
