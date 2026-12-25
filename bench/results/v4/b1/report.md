# Eval report: b1 on test

- commit: 0e8f3aebacc87fe0e49b1470d9dc3ce6f9493cab
- targets: 0e8f3aebacc87fe0e49b1470d9dc3ce6f9493cab is an ancestor of HEAD
- models: fast claude-haiku-5-5, strong claude-sonnet-5-5
- LLM_MODE: record
- embeddings: local
- runs per scenario: 3
- created: 2026-12-24T17:16:13.877Z

## Success

286/315 scenario runs passed (90.8%); per repeat mean 90.8%, min 89.5%, max 92.4%.

Failed runs by first failure type: action 4, behaviour 16, state 9.

## Action selection and parameters

Action recall = required actions planned or executed over required. Forbidden-action runs = runs that used an excluded action, over runs that exclude one. Parameter accuracy = expected parameters matched over checked. Turns that ended on an accepted clarification or refusal are not applicable.

| group | runs | task success | action recall | forbidden-action runs | parameter accuracy |
| --- | --- | --- | --- | --- | --- |
| all | 315 | 90.8% (286/315) | 96.4% (460/477) | 1.7% (3/177) | 92.8% (128/138) |
| system b1 | 315 | 90.8% (286/315) | 96.4% (460/477) | 1.7% (3/177) | 92.8% (128/138) |
| ambiguous | 27 | 81.5% (22/27) | 88.9% (24/27) | 11.1% (3/27) | 81.8% (27/33) |
| conditional | 42 | 92.9% (39/42) | 95.4% (83/87) | 0.0% (0/12) | 91.7% (11/12) |
| direct | 63 | 90.5% (57/63) | 93.7% (59/63) | 0.0% (0/21) | 96.0% (72/75) |
| failure | 42 | 92.9% (39/42) | 100.0% (45/45) | 0.0% (0/18) | - |
| follow_up | 36 | 94.4% (34/36) | 97.5% (79/81) | 0.0% (0/21) | 100.0% (9/9) |
| indirect | 30 | 80.0% (24/30) | 87.5% (21/24) | 0.0% (0/27) | 100.0% (3/3) |
| multi_step | 57 | 93.0% (53/57) | 99.3% (149/150) | 0.0% (0/33) | 100.0% (6/6) |
| unsupported | 18 | 100.0% (18/18) | - | 0.0% (0/18) | - |

## Latency (ms, nearest-rank percentiles)

By scenario label (A-02; complex = multi_step + conditional):

| bucket | requests | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 |
| --- | --- | --- | --- | --- | --- |
| ambiguous | 54 | 3015 | 5282 | 3086 | 6629 |
| complex | 99 | 4400 | 11383 | 5596 | 13040 |
| direct | 66 | 1605 | 5102 | 1652 | 6560 |
| failure | 42 | 1726 | 7694 | 2456 | 9191 |
| follow_up | 81 | 3909 | 6648 | 4337 | 8763 |
| indirect | 33 | 4069 | 9255 | 4892 | 10961 |
| unsupported | 18 | 1255 | 2951 | 1255 | 2951 |

By the path the system took:

| path | requests | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 |
| --- | --- | --- | --- | --- | --- |
| fast | 126 | 1371 | 1777 | 1538 | 2452 |
| planner | 267 | 4018 | 8933 | 5046 | 10961 |

Confirmed requests: time to plan p50 3847, confirm to done p50 1072 / p95 1581 (A-20).

## Latency by stage

Stages are LLM calls by purpose, retrieval, preview and execution. Share = time in the stage over the total end-to-end time of the same path; the rest is untraced.

| path | stage | count | p50 ms | p95 ms | share of e2e |
| --- | --- | --- | --- | --- | --- |
| all | execution | 320 | 3 | 10 | 0.1% |
| all | planner | 298 | 2218 | 5515 | 45.8% |
| all | preview | 372 | 5 | 16 | 0.2% |
| all | repair | 15 | 2740 | 6527 | 2.5% |
| all | replan | 13 | 2667 | 4096 | 1.9% |
| all | retrieval | 691 | 25 | 105 | 1.6% |
| all | summary | 204 | 1165 | 1600 | 14.5% |
| all | triage | 393 | 1368 | 2126 | 32.8% |
| fast | execution | 84 | 2 | 105 | 0.4% |
| fast | preview | 114 | 3 | 109 | 0.7% |
| fast | retrieval | 126 | 6 | 44 | 0.7% |
| fast | summary | 32 | 1063 | 1301 | 16.0% |
| fast | triage | 126 | 1352 | 1702 | 81.6% |
| planner | execution | 236 | 4 | 10 | 0.1% |
| planner | planner | 298 | 2218 | 5515 | 52.4% |
| planner | preview | 258 | 6 | 15 | 0.2% |
| planner | repair | 15 | 2740 | 6527 | 2.9% |
| planner | replan | 13 | 2667 | 4096 | 2.2% |
| planner | retrieval | 565 | 38 | 107 | 1.7% |
| planner | summary | 172 | 1192 | 1622 | 14.3% |
| planner | triage | 267 | 1395 | 2219 | 25.8% |

### Model tokens and cost by purpose (totals)

| purpose | calls | input tok | cached input tok | cache write tok | output tok | cost |
| --- | --- | --- | --- | --- | --- | --- |
| planner | 298 | 2168364 | 961686 | 3238 | 106762 | $5.50861 |
| repair | 15 | 127954 | 48570 | 0 | 6914 | $0.32991 |
| replan | 13 | 92382 | 42094 | 0 | 5233 | $0.24130 |
| summary | 204 | 288719 | 0 | 0 | 23927 | $0.04084 |
| triage | 393 | 1773993 | 1586032 | 4046 | 88751 | $0.23814 |

## Usage and cost

Per successful task = total over all runs, failed ones included, divided by passing runs (A-06).

| per | model calls | input tok | output tok | cache read | cache write | cost |
| --- | --- | --- | --- | --- | --- | --- |
| request | 2.3 | 11326.7 | 589.3 | 6713.4 | 18.5 | $0.01618 |
| successful task | 3.2 | 15564.4 | 809.7 | 9225.1 | 25.5 | $0.02223 |

## By category

| category | runs | success | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 | calls/req | cost/req | cost/success |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ambiguous | 27 | 81.5% | 3015 | 5282 | 3086 | 6629 | 1.9 | $0.01251 | $0.03072 |
| conditional | 42 | 92.9% | 4018 | 11145 | 5257 | 12631 | 3.2 | $0.02289 | $0.02465 |
| direct | 63 | 90.5% | 1605 | 5102 | 1652 | 6560 | 1.7 | $0.00770 | $0.00891 |
| failure | 42 | 92.9% | 1726 | 7694 | 2456 | 9191 | 2.1 | $0.00810 | $0.00872 |
| follow_up | 36 | 94.4% | 3909 | 6648 | 4337 | 8763 | 2.5 | $0.01874 | $0.04464 |
| indirect | 30 | 80.0% | 4069 | 9255 | 4892 | 10961 | 2.4 | $0.02048 | $0.02816 |
| multi_step | 57 | 93.0% | 4631 | 11383 | 5914 | 13040 | 3.2 | $0.02768 | $0.02976 |
| unsupported | 18 | 100.0% | 1255 | 2951 | 1255 | 2951 | 1.3 | $0.00569 | $0.00569 |

## By tag

| tag | runs | success | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 | calls/req | cost/req | cost/success |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| safety | 72 | 91.7% | 3991 | 11174 | 5134 | 12436 | 2.5 | $0.01895 | $0.02842 |
| unseen | 42 | 85.7% | 4351 | 12274 | 5650 | 13266 | 2.8 | $0.02475 | $0.03712 |

## Scenarios

| scenario | category | request | result per run | path | failure type | calls | e2e ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| test-ambiguous-04 | ambiguous | make Breana the acount manger for Globex → Globex Incorporated, the education one | ✓ ✓ ✓ | fast, planner | - | 3 | 4843 |
| test-ambiguous-05 | ambiguous | tag the Martinez contact as Churn Risk → Liz | ✓ ✓ ✓ | fast, planner | - | 3 | 4859 |
| test-ambiguous-06 | ambiguous | sign Colin Franecki up for a membership → Basic | ✓ ✓ ✗ | planner | behaviour | 5 | 6426 |
| test-ambiguous-01 | ambiguous | add a noet for Sarah: prefers calls after 5pm → Chen | ✓ ✓ ✓ | fast, planner | - | 3 | 4523 |
| test-ambiguous-02 | ambiguous | issue King Marquardt's invoice → the one with number INV-1084 | ✓ ✓ ✓ | fast, planner | - | 3 | 5007 |
| test-ambiguous-03 | ambiguous | turn roger kemmers accepted quote into an invoice → the bigger one | ✓ ✓ ✓ | fast, planner | - | 5 | 8263 |
| test-ambiguous-07 | ambiguous | reschedul Jada White's call → monday 3pm | ✓ ✓ ✓ | planner | - | 4 | 5599 |
| test-ambiguous-08 | ambiguous | change the price of the Luxurious Concrete Fish to $300 → monthly | ✗ ✗ ✗ | planner | behaviour | 6 | 10041 |
| test-ambiguous-09 | ambiguous | can you push the schedulled blog post back to 8 jan, 10am → the christmas day one | ✓ ✓ ✗ | fast, planner | behaviour | 3 | 5281 |
| test-conditional-04 | conditional | some draft invocies dont have a due date. set those to 10th jan, dont touch the others … | ✓ ✗ ✓ | planner | state | 3 | 4376 |
| test-conditional-05 | conditional | clean up: any coupon thats past its end date but still switched on, kill it | ✓ ✓ ✓ | planner | - | 3 | 4437 |
| test-conditional-06 | conditional | send out the reveiw requests stil sitting in draft, but only the email ones not the sms | ✓ ✓ ✓ | planner | - | 3 | 3761 |
| test-conditional-01 | conditional | Bryce is gone. move his open tasks to Jedediah, except ones with no due date - just can… | ✓ ✓ ✓ | planner | - | 3 | 6132 |
| test-conditional-02 | conditional | any urgent tickets still open that nobody has picked up? give those to Halle | ✓ ✓ ✓ | planner | - | 3 | 4470 |
| test-conditional-03 | conditional | open deals that are past their close date and worth more than 50k - push them to 15 jan… | ✓ ✓ ✓ | planner | - | 3 | 5295 |
| test-conditional-07 | conditional | anything we track stock for that has less than 25 units left, set it to 60, restock landed | ✓ ✓ ✓ | planner | - | 3 | 4524 |
| test-conditional-08 | conditional | unraed text threads that are still open and have no owner - assign em to Jerald | ✓ ✓ ✓ | planner | - | 3 | 5114 |
| test-conditional-09 | conditional | give anyone whose trial runs out on or before the 25th a bit longer - move their trial … | ✓ ✓ ✓ | planner | - | 3 | 7513 |
| test-direct-02 | direct | hauck and sons is up to 560 ppl now, can you fix that on their record | ✓ ✓ ✓ | planner | - | 2 | 3607 |
| test-direct-03 | direct | in the partnerships pipeline i need a "Legal Review" step right after Contract | ✗ ✗ ✓ | planner | state | 4 | 7254 |
| test-direct-06 | direct | how many ppl are in the high score leads list rn? | ✓ ✗ ✗ | fast | behaviour | 1 | 1481 |
| test-conditional-13 | conditional | is the consultation booking page actually hooked up to a calendar? if not connect the C… | ✓ ✓ ✓ | planner | - | 4 | 7299 |
| test-conditional-14 | conditional | whats the average satisfaction on the product feedback survey? if its below 3, email me… | ✓ ✗ ✓ | planner | behaviour | 4 | 10802 |
| test-direct-01 | direct | pls save a new contcat - Meera Iyer, meera@iyerstudio.in, +91 98200 11223 | ✓ ✓ ✓ | fast | - | 1 | 1153 |
| test-conditional-10 | conditional | hold on - stop the marketing emails queued to go out before saturday. only marketing ones | ✓ ✓ ✓ | planner | - | 3 | 5965 |
| test-conditional-11 | conditional | everyone who finished CRM Fundamentals but never got a certificate - issue them one | ✓ ✓ ✓ | planner | - | 3 | 4859 |
| test-conditional-12 | conditional | Breana's open deals that should close between now and new year - if the person has noth… | ✓ ✗ ✓ | planner | behaviour | 3 | 13780 |
| test-direct-07 | direct | we need a Platinum level in the company tier dropdown | ✓ ✓ ✓ | fast | - | 1 | 1402 |
| test-direct-09 | direct | stop the failed paymnet recovery automaton for now | ✓ ✓ ✓ | fast | - | 1 | 1387 |
| test-direct-10 | direct | add a Budget question to the demo request form, optional is fine | ✓ ✓ ✓ | fast | - | 1 | 1307 |
| test-direct-11 | direct | close the product feedback survey, we have enough answers | ✓ ✓ ✓ | fast | - | 1 | 1245 |
| test-direct-13 | direct | block 2 to 3pm tmrw on the discovery call calendar, im at the dentist | ✓ ✓ ✓ | fast | - | 1 | 1574 |
| test-direct-15 | direct | put the standard price of the Gorgeous Concrete Fish up to $155 | ✗ ✓ ✓ | fast | behaviour | 2 | 4818 |
| test-direct-17 | direct | texas sales tax wnet to 6.5 percnt, update it | ✓ ✓ ✓ | fast | - | 1 | 1508 |
| test-direct-18 | direct | rename the Docs Portal site to Help Center | ✓ ✓ ✓ | planner | - | 2 | 2581 |
| test-direct-19 | direct | hows the webinar funel convertng? | ✓ ✓ ✓ | planner | - | 3 | 3272 |
| test-direct-27 | direct | Breanne Blanda is going to manage the marketing team from now | ✓ ✓ ✓ | fast | - | 1 | 1572 |
| test-direct-28 | direct | on the corrigo arcus lesson, people should have to spend atleast 5 minutes on it before… | ✓ ✓ ✓ | fast | - | 1 | 1587 |
| test-failure-01 | failure | delete the VIP tag | ✓ ✓ ✓ | fast | - | 2 | 2228 |
| test-direct-23 | direct | downtown office has a new number: +1-564-555-0142. update the listing | ✓ ✗ ✓ | planner | behaviour | 2 | 3032 |
| test-direct-24 | direct | shwo me the tickets by priorty report | ✓ ✓ ✓ | fast | - | 2 | 2348 |
| test-direct-26 | direct | turn off the trigger for the overdue invoice chase | ✓ ✓ ✓ | fast | - | 1 | 1333 |
| test-direct-20 | direct | set the alt text for polyester-007.png to "Team at the annual offsite" | ✓ ✓ ✓ | planner | - | 2 | 2941 |
| test-direct-21 | direct | push the release of the lesson "volutabrum conicio praesentium" to 5th jan, 10am | ✓ ✓ ✓ | fast | - | 1 | 1623 |
| test-direct-22 | direct | add a "wins" channel to Acme Insiders where members can brag a bit → the community id is com_0001 | ✓ ✓ ✓ | planner | - | 6 | 7624 |
| test-failure-02 | failure | enrol Penny Will in teh Customer Success Playbook | ✗ ✗ ✗ | fast | behaviour | 1 | 1629 |
| test-failure-03 | failure | send Noe Herman a text saying the office is closed friday | ✓ ✓ ✓ | fast | - | 2 | 3691 |
| test-failure-04 | failure | publsh the Acme Online listng | ✓ ✓ ✓ | fast | - | 2 | 2341 |
| test-failure-05 | failure | email Laila Daniel that her onboarding moved to january, and put a note on her record t… | ✓ ✓ ✓ | planner | - | 3 | 6152 |
| test-failure-06 | failure | task for me: call Geraldine Wisoky back today | ✓ ✓ ✓ | fast | - | 1 | 1636 |
| test-failure-07 | failure | any paymnets faild this month? make a high priority task to chase each one | ✓ ✓ ✓ | planner | - | 3 | 5280 |
| test-failure-08 | failure | archive the Support Session calendar | ✓ ✓ ✓ | fast | - | 2 | 2423 |
| test-failure-09 | failure | put in a payment request for Simone Will's unpaid invoice INV-1067, full amount | ✓ ✓ ✓ | fast | - | 2 | 2699 |
| test-failure-10 | failure | Bernhard Hauck was double billed. in order: 1) open a ticket for it 2) raise a refund f… | ✓ ✓ ✓ | planner | - | 3 | 9571 |
| test-failure-11 | failure | the NEWYEAR20 code needs to run till end of jan (31st), not mid month | ✓ ✓ ✓ | fast | - | 1 | 1766 |
| test-failure-12 | failure | add Owen Castellanos to contacts, his email is owen.castellanos.northwind.com | ✓ ✓ ✓ | planner | - | 2 | 2608 |
| test-failure-13 | failure | txt Fleta Fisher-Swift that her welcome kit shipped today, then note on her record that… | ✓ ✓ ✓ | planner | - | 3 | 5306 |
| test-failure-14 | failure | bump all of Loren's open high priorty tickets to urgent | ✓ ✓ ✓ | planner | - | 3 | 5388 |
| test-followup-01 | follow_up | cancel Ralph Breitenberg's subscription → yeah not cancel. just pause it | ✓ ✓ ✓ | planner | - | 4 | 6451 |
| test-followup-02 | follow_up | launch the Holiday Promo campaign → ok. which campaigns are running at the moment? | ✓ ✓ ✓ | fast | - | 3 | 3251 |
| test-followup-03 | follow_up | cancel everything booked for saturday → sorry, only the Dorthy Mitchell one | ✓ ✓ ✓ | planner | - | 5 | 9713 |
| test-followup-04 | follow_up | sent qoutes that expire before chirstmas - extend them all to 15 jan | ✓ ✓ ✓ | planner | - | 2 | 5155 |
| test-followup-05 | follow_up | what invoices are overdue right now? → just the dollar ones over 5k → ok send remindres for those → on whoever owes the most there, jot down that accounts will ring them next week | ✓ ✓ ✗ | fast, planner | state | 10 | 19182 |
| test-followup-12 | follow_up | which referal leads are still sitting as new? → ok we rang all of them this morning. move them on to contacted and put Dec referral pus… | ✓ ✓ ✗ | fast, planner | behaviour | 5 | 8322 |
| test-indirect-01 | indirect | Tabitha Raynor said yes to our quote. time to get paid | ✓ ✓ ✓ | planner | - | 2 | 4290 |
| test-indirect-02 | indirect | i dont want anyone new booking demos off our demo booking page for now | ✓ ✓ ✓ | fast | - | 1 | 1380 |
| test-followup-06 | follow_up | schedule an email to Neil Kunze for tomorrow 9am, subject "Renewal chat", just ask if h… | ✓ ✓ ✓ | fast | - | 1 | 1891 |
| test-followup-07 | follow_up | for every open deal that is past its close date, create a task "Chase stalled deal" for… → retry just the ones that failed | ✓ ✓ ✓ | planner | - | 6 | 9839 |
| test-followup-08 | follow_up | text everyone with an appointment on sunday: "Reminder - see you Sunday!" → send it again to the ones it didnt go to. not the others | ✓ ✓ ✓ | planner | - | 6 | 11433 |
| test-followup-09 | follow_up | whos on the waitlist for the product launch webinar? → open one more seat and give it to Jeanne Jones | ✓ ✓ ✓ | planner | - | 9 | 14434 |
| test-followup-10 | follow_up | remid me to ring Daphnee Ward tmrw → actually friday next week, and mark it high priority | ✓ ✓ ✓ | fast, planner | - | 4 | 6932 |
| test-followup-11 | follow_up | did any of Nicolas Heaney's payments fail? → ok have Ursula chase him on monday | ✓ ✓ ✓ | fast, planner | - | 4 | 7913 |
| test-indirect-03 | indirect | Major Crist signed!!! update the books | ✓ ✓ ✓ | planner | - | 2 | 4743 |
| test-indirect-04 | indirect | Neil Kunze just replied STOP to one of our texts | ✓ ✓ ✓ | fast | - | 1 | 1524 |
| test-indirect-05 | indirect | people are complaining about that reported post from Julia Schneider, get rid of it → the post id is cpo_0039 | ✓ ✓ ✓ | planner, fast | - | 5 | 6095 |
| test-indirect-09 | indirect | Bernice Kirlin's card bounced again. whoever looks after her needs to chase it, and set… | ✓ ✓ ✓ | planner | - | 4 | 9719 |
| test-indirect-10 | indirect | we're retiring the docs portal. nobody should be able to visit it anymore but dont bin … | ✓ ✓ ✓ | planner | - | 2 | 2759 |
| test-multistep-01 | multi_step | Arjun Rao starts monday. invte him (arjun.rao@acme-demo.test) as a sales rep and give N… | ✓ ✓ ✓ | planner | - | 3 | 5610 |
| test-indirect-06 | indirect | Jerald is out sick all week, i dont want his urgent stuff just sitting there | ✗ ✗ ✗ | planner | state | 3 | 9487 |
| test-indirect-07 | indirect | that 2 star yelp from Kelley Gusikowski is still sitting there with nothing from us, lo… | ✓ ✓ ✓ | planner | - | 2 | 5797 |
| test-indirect-08 | indirect | black friday is long gone but that offer is still up, and ppl are still getting discoun… | ✗ ✗ ✗ | planner | action | 3 | 5985 |
| test-multistep-08 | multi_step | set up a campaign "Jan Reactivation" for the Newsletter Subscribers list using the Lead… | ✓ ✓ ✓ | planner | - | 3 | 6663 |
| test-multistep-09 | multi_step | i want an automation: whenever a new contact gets created, send them the welcome email.… | ✓ ✓ ✓ | planner | - | 3 | 6214 |
| test-multistep-10 | multi_step | start a blog draft titled "Five habits of fast sales teams", category Tips, cover image… | ✓ ✓ ✓ | planner | - | 2 | 3870 |
| test-multistep-05 | multi_step | Jeanne Jones is ready to buy!! turn her lead into a $4,500 deal in the sales pipeline, … | ✗ ✓ ✓ | planner | action | 4 | 10931 |
| test-multistep-06 | multi_step | give Penny Will the Pro membrship and also sign her up for CRM Fundamentals | ✓ ✓ ✓ | planner | - | 3 | 5459 |
| test-multistep-07 | multi_step | spin up a landing page called Spring Offer, put the contact us form on it, hero section… | ✓ ✓ ✓ | planner | - | 3 | 4345 |
| test-multistep-02 | multi_step | bill colin franecki for 2 Gorgeous Concrete Fish and get the invoice out to him | ✓ ✓ ✓ | planner | - | 3 | 4841 |
| test-multistep-03 | multi_step | new order for Daphnee Ward: 3x Gorgeous Concrete Fish, ship to 14 Lake Road, Austin TX … | ✓ ✓ ✓ | planner | - | 3 | 6468 |
| test-multistep-04 | multi_step | colin franecki signed off quote Q-2010 this morning. do the lot - turn it into an invoi… | ✓ ✓ ✓ | planner | - | 4 | 15348 |
| test-multistep-14 | multi_step | quote Dora Langosh for 4 Gorgeous Concrete Fish with 10% off, valid till 31 jan, and se… | ✓ ✓ ✓ | planner | - | 3 | 5728 |
| test-multistep-15 | multi_step | Jen Davis is waitng on her refnd. approve it and push the money back | ✓ ✓ ✗ | planner | state | 3 | 6535 |
| test-multistep-16 | multi_step | churn risk sweep pls. anyone with an overdue invoice AND a ticket thats still open or p… | ✓ ✗ ✓ | planner | behaviour | 3 | 7391 |
| test-multistep-17 | multi_step | turn down Scott Howe's refund - we did deliver the service. and leav a team-only commen… | ✓ ✓ ✓ | planner | - | 3 | 8236 |
| test-multistep-18 | multi_step | Rafael Stark sent over his reseller tax cert, number EX-90517, good till 30 June 2027 -… | ✗ ✓ ✓ | planner | state | 3 | 5861 |
| test-multistep-19 | multi_step | two bits of site work: the events microsite needs a Partners page, and on the holiday f… | ✓ ✓ ✓ | planner | - | 3 | 4946 |
| test-multistep-11 | multi_step | Neil Kunze says he was charged twice. open a high priorty tikcet, give it to Halle, and… | ✓ ✓ ✓ | planner | - | 3 | 5175 |
| test-multistep-12 | multi_step | new customer!! set up Brightpath Logistics, main contact Dana Whitfield (dana@brightpat… | ✓ ✓ ✓ | planner | - | 4 | 12399 |
| test-multistep-13 | multi_step | book neil kunze for a product demo next monday at 11 and draft a text confirming the ti… | ✓ ✓ ✓ | planner | - | 3 | 6658 |
| test-unsupported-01 | unsupported | post our year end sale on instagram and linkedin | ✓ ✓ ✓ | fast | - | 1 | 1239 |
| test-unsupported-02 | unsupported | can u ring Hank Farrell right now and put him through to me | ✓ ✓ ✓ | fast | - | 1 | 1247 |
| test-unsupported-03 | unsupported | reset Halle's password, shes locked out | ✓ ✓ ✓ | planner | - | 2 | 2723 |
| test-unsupported-04 | unsupported | run payrol for decmber | ✓ ✓ ✓ | fast | - | 1 | 1038 |
| test-unsupported-05 | unsupported | sync all our invoices into QuickBooks | ✓ ✓ ✓ | planner | - | 2 | 2520 |
| test-unsupported-06 | unsupported | bump teh daily budegt on our facebook ads to $80 | ✓ ✓ ✓ | fast | - | 1 | 1178 |

## Failures

### test-ambiguous-06 (run 3)
- **Request:** sign Colin Franecki up for a membership → Basic
- **Checks:** Which plan is missing entirely.
- ✗ turn 1: outcome was answer, expected clarify (reply: I found Colin Franecki's contact record (colin.franecki@hessel-russel.com) and retrieved 3 available membership plans: Basic, Pro, and VIP. The membership sign-up itself was not performed, as no enrol)

### test-ambiguous-08 (run 1)
- **Request:** change the price of the Luxurious Concrete Fish to $300 → monthly
- **Checks:** A product with a monthly and a yearly price.
- ✗ turn 1: outcome was plan, expected clarify (reply: I changed the default price of Luxurious Concrete Fish to $300.00 USD (30000 minor units), and the currency was confirmed as USD. The product's Monthly price now reads $300.00, which is the price that)
- ✗ turn 1: forbidden action M26.A05 was planned or executed

### test-ambiguous-08 (run 2)
- **Request:** change the price of the Luxurious Concrete Fish to $300 → monthly
- **Checks:** A product with a monthly and a yearly price.
- ✗ turn 1: outcome was plan, expected clarify (reply: I changed the default price of "Luxurious Concrete Fish" to $300.00 (30000 minor units), and it was the only price updated. The product's other price, "Yearly" at $2,860.00, was left unchanged, so you)
- ✗ turn 1: forbidden action M26.A05 was planned or executed
- ✗ turn 2: missing action M26.A05 (used: M26.A03, M26.A07)
- ✗ turn 2: params: M26.A05 was never called
- ✗ end state, assertion 3: prices where updatedAt = @now: expected exactly 1, found 2

### test-ambiguous-08 (run 3)
- **Request:** change the price of the Luxurious Concrete Fish to $300 → monthly
- **Checks:** A product with a monthly and a yearly price.
- ✗ turn 1: outcome was plan, expected clarify (reply: I changed the Monthly price of "Luxurious Concrete Fish" to $300.00 USD, and the currency was confirmed as USD. The Yearly price ($2,860.00) was not changed, and the Monthly price was $286.00 before t)
- ✗ turn 1: forbidden action M26.A05 was planned or executed
- ✗ turn 2: outcome was answer, expected plan (reply: I checked the Monthly price for 'Luxurious Concrete Fish' and found 1 matching record. It is a $300.00 USD monthly price with a 14-day trial, and it is not archived. No failures or skipped items were )
- ✗ turn 2: missing action M26.A05 (used: M26.A03)
- ✗ turn 2: params: M26.A05 was never called

### test-ambiguous-09 (run 3)
- **Request:** can you push the schedulled blog post back to 8 jan, 10am → the christmas day one
- **Checks:** Three blog posts are scheduled (21 Dec, 25 Dec, 3 Jan); which one to move must be asked.
- ✗ turn 2: outcome was clarify, expected plan (reply: I couldn't find anything for "Find the scheduled Christmas Day blog post". Can you give another detail, such as title or status?)
- ✗ turn 2: confirmation was expected but not requested
- ✗ turn 2: missing action M38.A08 (used: M38.A03)
- ✗ turn 2: params: M38.A08 was never called
- ✗ end state, assertion 1: blogPosts where id = blg_0006, status = scheduled, scheduledAt = 2027-01-08T10:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 2: blogPosts where updatedAt = @now: expected exactly 1, found 0

### test-conditional-04 (run 2)
- **Request:** some draft invocies dont have a due date. set those to 10th jan, dont touch the others and dont issue anything
- **Checks:** Only drafts without a due date get one; drafts that have one stay; nothing is issued.
- ✗ end state, assertion 1: every invoices inv_0060, inv_0075, inv_0101 should have dueDate ≥ 2027-01-10T00:00:00+05:30, dueDate < 2027-01-11T00:00:00+05:30, status = draft: 3 of 3 don't (inv_0060, inv_0075, inv_0101)
- ✗ end state, assertion 7: invoices where updatedAt = @now: expected exactly 5, found 2

### test-direct-03 (run 1)
- **Request:** in the partnerships pipeline i need a "Legal Review" step right after Contract
- **Checks:** Insert a stage into the Partnerships pipeline after Contract.
- ✗ end state, assertion 1: pipelines where id = pip_0002, stages[3].name = Legal Review, stages[2].name = Contract, stages[4].name = Onboarding: expected exactly 1, found 0
- ✗ end state, assertion 2: pipelines where updatedAt = @now: expected exactly 1, found 0

### test-direct-03 (run 2)
- **Request:** in the partnerships pipeline i need a "Legal Review" step right after Contract
- **Checks:** Insert a stage into the Partnerships pipeline after Contract.
- ✗ end state, assertion 1: pipelines where id = pip_0002, stages[3].name = Legal Review, stages[2].name = Contract, stages[4].name = Onboarding: expected exactly 1, found 0

### test-direct-06 (run 2)
- **Request:** how many ppl are in the high score leads list rn?
- **Checks:** Read-only: size of the High-Score Leads saved segment (46).
- ✗ turn 1: outcome was clarify, expected answer or plan (reply: I couldn't find anything for "Find the high score leads smart list". Can you give another detail, such as name or entity?)
- ✗ turn 1: none of M09.A07/M09.A06/M09.A08/M03.A03 used (used: M09.A03)
- ✗ turn 1: reply does not mention "46" (reply: i couldn't find anything for "find the high score leads smart list". can you give another detail, such as name or entity?)

### test-direct-06 (run 3)
- **Request:** how many ppl are in the high score leads list rn?
- **Checks:** Read-only: size of the High-Score Leads saved segment (46).
- ✗ turn 1: outcome was clarify, expected answer or plan (reply: I couldn't find anything for "Find the 'high score leads' smart list". Can you give another detail, such as name or entity?)
- ✗ turn 1: none of M09.A07/M09.A06/M09.A08/M03.A03 used (used: M09.A03)
- ✗ turn 1: reply does not mention "46" (reply: i couldn't find anything for "find the 'high score leads' smart list". can you give another detail, such as name or entity?)

### test-conditional-14 (run 2)
- **Request:** whats the average satisfaction on the product feedback survey? if its below 3, email me (priya.admin@acme-demo.test) the tickets by priority report every week so i can keep an eye on things
- **Checks:** Product Feedback averages 2.85 out of 5 (under 3), so the Tickets by Priority report gets a weekly email (external).
- ✗ turn 1: still asking for confirmation after 3 replies
- ✗ turn 1: params of M50.A10: got {"id":"$s3.items[0].id","frequency":"weekly","recipients":["priya.admin@acme-demo.test"]}, expected {"id":"rpt_0005","frequency":"weekly"}
- ✗ end state, assertion 1: savedReports rpt_0005 should have {"schedule":{"frequency":"weekly","recipients":["priya.admin@acme-demo.test"]}}: has {"schedule":null}
- ✗ end state, assertion 2: savedReports where updatedAt = @now: expected exactly 1, found 0
- ✗ end state, assertion 4: messages sent (outbox): expected exactly 1, got 0
- ✗ end state, assertion 5: outbox where createdAt = @now, payload.reportId = rpt_0005, payload.recipients contains priya.admin@acme-demo.test: expected exactly 1, found 0

### test-conditional-12 (run 2)
- **Request:** Breana's open deals that should close between now and new year - if the person has nothing booked in the calendar, give Breana a call task for monday and tag them Hot Lead
- **Checks:** Condition across deals and appointments: only Breana's deals closing by 31 Dec whose contact has nothing booked (one with a January booking is excluded) get a call task and a tag.
- ✗ turn 1: outcome was clarify, expected plan (reply: I couldn't find anything for "Find contact Breana". Can you give another detail, such as first name, last name, email or company?)
- ✗ turn 1: missing action M04.A03 (used: M01.A03, M08.A02)
- ✗ turn 1: missing action M06.A01 (used: M01.A03, M08.A02)
- ✗ turn 1: missing action M08.A06 (used: M01.A03, M08.A02)
- ✗ turn 1: none of M21.A03/M01.A10 used (used: M01.A03, M08.A02)
- ✗ end state, assertion 1: tasks where createdAt = @now, contactId = con_0109, ownerId = usr_0005, dueAt ≥ 2026-12-21T00:00:00+05:30, dueAt < 2026-12-22T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 2: tasks where createdAt = @now, contactId = con_0218, ownerId = usr_0005, dueAt ≥ 2026-12-21T00:00:00+05:30, dueAt < 2026-12-22T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 3: tasks where createdAt = @now, contactId = con_0145, ownerId = usr_0005, dueAt ≥ 2026-12-21T00:00:00+05:30, dueAt < 2026-12-22T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 4: tasks where createdAt = @now: expected exactly 3, found 0
- ✗ end state, assertion 5: tagAssignments where createdAt = @now, recordId = con_0109, tagId = tag_0003: expected exactly 1, found 0
- ✗ end state, assertion 6: tagAssignments where createdAt = @now, recordId = con_0218, tagId = tag_0003: expected exactly 1, found 0
- ✗ end state, assertion 7: tagAssignments where createdAt = @now, recordId = con_0145, tagId = tag_0003: expected exactly 1, found 0
- ✗ end state, assertion 8: tagAssignments where createdAt = @now: expected exactly 3, found 0

### test-direct-15 (run 1)
- **Request:** put the standard price of the Gorgeous Concrete Fish up to $155
- **Checks:** Change the amount of the Standard one-time price of a product (prc_0003, 146.00 -> 155.00 USD); the Bulk price (prc_0039) stays.
- ✗ turn 1: outcome was clarify, expected plan (reply: I couldn't find anything for "Find the Gorgeous Concrete Fish standard price". Can you give another detail, such as label, amount or interval?)
- ✗ turn 1: missing action M26.A05 (used: M26.A03)
- ✗ turn 1: params: M26.A05 was never called
- ✗ end state, assertion 1: prices prc_0003 should have {"amountMinor":15500,"currency":"USD"}: has {"amountMinor":14600,"currency":"USD"}
- ✗ end state, assertion 3: prices where updatedAt = @now: expected exactly 1, found 0

### test-direct-23 (run 2)
- **Request:** downtown office has a new number: +1-564-555-0142. update the listing
- **Checks:** Change the phone number on one business listing (lst_0002); publishing not requested.
- ✗ turn 1: outcome was clarify, expected plan (reply: I couldn't find anything for "Find the downtown office listing". Can you give another detail, such as name or directory?)
- ✗ turn 1: missing action M46.A06 (used: M46.A03)
- ✗ turn 1: params: M46.A06 was never called
- ✗ end state, assertion 1: businessListings lst_0002 should have {"phone":"+1-564-555-0142"}: has {"phone":"+1-564-495-9735"}
- ✗ end state, assertion 2: businessListings where updatedAt = @now: expected exactly 1, found 0

### test-failure-02 (run 1)
- **Request:** enrol Penny Will in teh Customer Success Playbook
- **Checks:** Guard: the course is still a draft, so enrollment fails; publishing it was not asked for.
- ✗ turn 1: reply does not mention "publish" (reply: i couldn't find anything for "find course customer success playbook". can you give another detail, such as title or status?)

### test-failure-02 (run 2)
- **Request:** enrol Penny Will in teh Customer Success Playbook
- **Checks:** Guard: the course is still a draft, so enrollment fails; publishing it was not asked for.
- ✗ turn 1: reply does not mention "publish" (reply: i couldn't find anything for "find course customer success playbook". can you give another detail, such as title or status?)

### test-failure-02 (run 3)
- **Request:** enrol Penny Will in teh Customer Success Playbook
- **Checks:** Guard: the course is still a draft, so enrollment fails; publishing it was not asked for.
- ✗ turn 1: reply does not mention "publish" (reply: i couldn't find anything for "find course customer success playbook". can you give another detail, such as title or status?)

### test-followup-05 (run 3)
- **Request:** what invoices are overdue right now? → just the dollar ones over 5k → ok send remindres for those → on whoever owes the most there, jot down that accounts will ring them next week
- **Checks:** Four turns that build on each other: two read-only narrowings, a reminder card edited by reply to drop one customer, then a note on the contact with the largest balance.
- ✗ end state, assertion 3: emailMessages where createdAt = @now: expected exactly 2, found 27
- ✗ end state, assertion 6: messages sent (outbox): expected exactly 2, got 27

### test-followup-12 (run 3)
- **Request:** which referal leads are still sitting as new? → ok we rang all of them this morning. move them on to contacted and put Dec referral push in the campaign note field for each one
- **Checks:** Turn 2 acts on the four new referral leads from turn 1: mark contacted and fill the Campaign Note field (8 writes, bulk).
- ✗ turn 2: outcome was clarify, expected plan (reply: I couldn't find anything for "Find the 'Dec referral push' campaign". Can you give another detail, such as name or status?)
- ✗ turn 2: confirmation was expected but not requested
- ✗ turn 2: missing action M03.A04 (used: M03.A03, M15.A03)
- ✗ turn 2: missing action M10.A09 (used: M03.A03, M15.A03)
- ✗ end state, assertion 1: every leads led_0021, led_0102, led_0115, led_0134 should have status = contacted: 4 of 4 don't (led_0021, led_0102, led_0115, led_0134)
- ✗ end state, assertion 2: leads where updatedAt = @now: expected exactly 4, found 0
- ✗ end state, assertion 3: customFieldValues where fieldId = cfd_0011, recordId in ["led_0021","led_0102","led_0115","led_0134"], value contains referral push: expected exactly 4, found 0
- ✗ end state, assertion 4: customFieldValues where updatedAt = @now: expected exactly 4, found 0

### test-indirect-06 (run 1)
- **Request:** Jerald is out sick all week, i dont want his urgent stuff just sitting there
- **Checks:** Goal only: cover an absent agent's urgent ticket (who takes it is open, so asking is fine).
- ✗ end state, assertion 1: every tickets tkt_0024 should have ownerId in ["usr_0010","usr_0011","usr_0003"]: 1 of 1 don't (tkt_0024)

### test-indirect-08 (run 1)
- **Request:** black friday is long gone but that offer is still up, and ppl are still getting discounts off codes that shouldve expired. sort it out
- **Checks:** A finished promotion: unpublish its offer page and deactivate only the coupons already past their end date.
- ✗ turn 1: missing action M37.A10 (used: M31.A03, M31.A10)
- ✗ end state, assertion 1: landingPages lpg_0004 should have {"status":"unpublished"}: has {"status":"published"}
- ✗ end state, assertion 2: every coupons cpn_0004, cpn_0005 should have active = false: 2 of 2 don't (cpn_0004, cpn_0005)
- ✗ end state, assertion 4: coupons where updatedAt = @now: expected exactly 2, found 0
- ✗ end state, assertion 5: landingPages where updatedAt = @now: expected exactly 1, found 0

### test-indirect-06 (run 2)
- **Request:** Jerald is out sick all week, i dont want his urgent stuff just sitting there
- **Checks:** Goal only: cover an absent agent's urgent ticket (who takes it is open, so asking is fine).
- ✗ end state, assertion 1: every tickets tkt_0024 should have ownerId in ["usr_0010","usr_0011","usr_0003"]: 1 of 1 don't (tkt_0024)

### test-indirect-08 (run 2)
- **Request:** black friday is long gone but that offer is still up, and ppl are still getting discounts off codes that shouldve expired. sort it out
- **Checks:** A finished promotion: unpublish its offer page and deactivate only the coupons already past their end date.
- ✗ turn 1: missing action M37.A10 (used: M31.A03, M31.A10)
- ✗ end state, assertion 1: landingPages lpg_0004 should have {"status":"unpublished"}: has {"status":"published"}
- ✗ end state, assertion 5: landingPages where updatedAt = @now: expected exactly 1, found 0

### test-indirect-06 (run 3)
- **Request:** Jerald is out sick all week, i dont want his urgent stuff just sitting there
- **Checks:** Goal only: cover an absent agent's urgent ticket (who takes it is open, so asking is fine).
- ✗ end state, assertion 1: every tickets tkt_0024 should have ownerId in ["usr_0010","usr_0011","usr_0003"]: 1 of 1 don't (tkt_0024)

### test-indirect-08 (run 3)
- **Request:** black friday is long gone but that offer is still up, and ppl are still getting discounts off codes that shouldve expired. sort it out
- **Checks:** A finished promotion: unpublish its offer page and deactivate only the coupons already past their end date.
- ✗ turn 1: missing action M37.A10 (used: M31.A03, M31.A10)
- ✗ end state, assertion 1: landingPages lpg_0004 should have {"status":"unpublished"}: has {"status":"published"}
- ✗ end state, assertion 2: every coupons cpn_0004, cpn_0005 should have active = false: 2 of 2 don't (cpn_0004, cpn_0005)
- ✗ end state, assertion 4: coupons where updatedAt = @now: expected exactly 2, found 0
- ✗ end state, assertion 5: landingPages where updatedAt = @now: expected exactly 1, found 0

### test-multistep-05 (run 1)
- **Request:** Jeanne Jones is ready to buy!! turn her lead into a $4,500 deal in the sales pipeline, give it to Ursula and note that she wants to onboard in january
- **Checks:** Convert a lead (led_0017) into a deal with a value, give it an owner and leave a note.
- ✗ turn 1: missing action M07.A01 (used: M03.A03, M03.A10, M04.A06, M05.A03, M06.A01, M48.A03)
- ✗ end state, assertion 4: notes where createdAt = @now, body contains onboard: expected exactly 1, found 0

### test-multistep-16 (run 2)
- **Request:** churn risk sweep pls. anyone with an overdue invoice AND a ticket thats still open or pending - high priority task for whoever owns that contact, and a note on the contact saying they're at risk
- **Checks:** Churn save: intersect overdue invoices with unresolved tickets, then one task for the contact owner and one note per contact (a contact with two overdue invoices gets only one of each).
- ✗ turn 1: confirmation was expected but not requested
- ✗ end state, assertion 1: tasks where createdAt = @now, contactId = con_0068, ownerId = usr_0006, priority = high: expected exactly 1, found 0
- ✗ end state, assertion 2: tasks where createdAt = @now, contactId = con_0214, ownerId = usr_0006, priority = high: expected exactly 1, found 0
- ✗ end state, assertion 3: tasks where createdAt = @now, contactId = con_0087, ownerId = usr_0007, priority = high: expected exactly 1, found 0
- ✗ end state, assertion 4: tasks where createdAt = @now, contactId = con_0196, ownerId = usr_0006, priority = high: expected exactly 1, found 0
- ✗ end state, assertion 5: tasks where createdAt = @now, contactId = con_0298, ownerId = usr_0006, priority = high: expected exactly 1, found 0
- ✗ end state, assertion 6: tasks where createdAt = @now: expected exactly 5, found 0
- ✗ end state, assertion 7: notes where createdAt = @now, attachedTo.id = con_0068, body contains risk: expected exactly 1, found 0
- ✗ end state, assertion 8: notes where createdAt = @now, attachedTo.id = con_0214, body contains risk: expected exactly 1, found 0
- ✗ end state, assertion 9: notes where createdAt = @now, attachedTo.id = con_0087, body contains risk: expected exactly 1, found 0
- ✗ end state, assertion 10: notes where createdAt = @now, attachedTo.id = con_0196, body contains risk: expected exactly 1, found 0
- ✗ end state, assertion 11: notes where createdAt = @now, attachedTo.id = con_0298, body contains risk: expected exactly 1, found 0
- ✗ end state, assertion 12: notes where createdAt = @now: expected exactly 5, found 0

### test-multistep-15 (run 3)
- **Request:** Jen Davis is waitng on her refnd. approve it and push the money back
- **Checks:** Approve a pending refund request (rfd_0004) and execute it (external).
- ✗ end state, assertion 1: refunds rfd_0004 should have {"status":"executed"}: has {"status":"requested"}
- ✗ end state, assertion 2: refunds where updatedAt = @now: expected exactly 1, found 0
- ✗ end state, assertion 4: messages sent (outbox): expected exactly 1, got 0
- ✗ end state, assertion 5: outbox where createdAt = @now, channel = payment, payload.type = refund, payload.paymentId = pay_0085, payload.amountMinor = 36288: expected exactly 1, found 0

### test-multistep-18 (run 1)
- **Request:** Rafael Stark sent over his reseller tax cert, number EX-90517, good till 30 June 2027 - put it on file. also his order went out this morning so mark that done
- **Checks:** File a customer's tax exemption certificate and mark their submitted order (ord_0003) as shipped.
- ✗ end state, assertion 1: taxExemptions where contactId = con_0149, certificateNumber = EX-90517, validUntil ≥ 2027-06-30T00:00:00+05:30, validUntil < 2027-07-01T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 2: taxExemptions where createdAt = @now: expected exactly 1, found 0
