# Eval report: b0plus on test

- commit: 0e8f3aebacc87fe0e49b1470d9dc3ce6f9493cab
- targets: 0e8f3aebacc87fe0e49b1470d9dc3ce6f9493cab is an ancestor of HEAD
- models: fast claude-haiku-5-5, strong claude-sonnet-5-5
- LLM_MODE: record
- embeddings: local
- runs per scenario: 1 (single run)
- created: 2026-12-24T17:57:58.174Z

## Success

80/105 scenario runs passed (76.2%); per repeat mean 76.2%, min 76.2%, max 76.2%.

Failed runs by first failure type: action 6, behaviour 14, crash 1, state 4.

## Action selection and parameters

Action recall = required actions planned or executed over required. Forbidden-action runs = runs that used an excluded action, over runs that exclude one. Parameter accuracy = expected parameters matched over checked. Turns that ended on an accepted clarification or refusal are not applicable.

| group | runs | task success | action recall | forbidden-action runs | parameter accuracy |
| --- | --- | --- | --- | --- | --- |
| all | 105 | 76.2% (80/105) | 85.5% (136/159) | 3.4% (2/59) | 80.4% (37/46) |
| system b0plus | 105 | 76.2% (80/105) | 85.5% (136/159) | 3.4% (2/59) | 80.4% (37/46) |
| ambiguous | 9 | 66.7% (6/9) | 77.8% (7/9) | 11.1% (1/9) | 72.7% (8/11) |
| conditional | 14 | 85.7% (12/14) | 93.1% (27/29) | 0.0% (0/4) | 100.0% (4/4) |
| direct | 21 | 85.7% (18/21) | 85.7% (18/21) | 14.3% (1/7) | 84.0% (21/25) |
| failure | 14 | 85.7% (12/14) | 93.3% (14/15) | 0.0% (0/6) | - |
| follow_up | 12 | 50.0% (6/12) | 74.1% (20/27) | 0.0% (0/7) | 66.7% (2/3) |
| indirect | 10 | 50.0% (5/10) | 62.5% (5/8) | 0.0% (0/9) | 0.0% (0/1) |
| multi_step | 19 | 78.9% (15/19) | 90.0% (45/50) | 0.0% (0/11) | 100.0% (2/2) |
| unsupported | 6 | 100.0% (6/6) | - | 0.0% (0/6) | - |

## Latency (ms, nearest-rank percentiles)

By scenario label (A-02; complex = multi_step + conditional):

| bucket | requests | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 |
| --- | --- | --- | --- | --- | --- |
| ambiguous | 18 | 3311 | 7428 | 3311 | 7428 |
| complex | 33 | 6602 | 15973 | 7426 | 15973 |
| direct | 22 | 4654 | 7308 | 4654 | 7308 |
| failure | 14 | 4939 | 12046 | 7393 | 16963 |
| follow_up | 27 | 4262 | 10697 | 4752 | 14460 |
| indirect | 11 | 4937 | 14133 | 4937 | 14133 |
| unsupported | 6 | 2199 | 2744 | 2199 | 2744 |

By the path the system took:

| path | requests | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 |
| --- | --- | --- | --- | --- | --- |
| none | 1 | 442 | 442 | 442 | 442 |
| react | 130 | 4910 | 12046 | 5321 | 14080 |

Confirmed requests: time to plan p50 4548, confirm to done p50 2016 / p95 7422 (A-20).

## Latency by stage

Stages are LLM calls by purpose, retrieval, preview and execution. Share = time in the stage over the total end-to-end time of the same path; the rest is untraced.

| path | stage | count | p50 ms | p95 ms | share of e2e |
| --- | --- | --- | --- | --- | --- |
| all | baseline | 429 | 1816 | 3218 | 98.8% |
| react | baseline | 429 | 1816 | 3218 | 98.9% |

### Model tokens and cost by purpose (totals)

| purpose | calls | input tok | cached input tok | cache write tok | output tok | cost |
| --- | --- | --- | --- | --- | --- | --- |
| baseline | 429 | 1056558 | 3704273 | 1565201 | 67228 | $7.06883 |

## Usage and cost

Per successful task = total over all runs, failed ones included, divided by passing runs (A-06).

| per | model calls | input tok | output tok | cache read | cache write | cost |
| --- | --- | --- | --- | --- | --- | --- |
| request | 3.3 | 8065.3 | 513.2 | 28276.9 | 11948.1 | $0.05396 |
| successful task | 5.4 | 13207.0 | 840.4 | 46303.4 | 19565.0 | $0.08836 |

## By category

| category | runs | success | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 | calls/req | cost/req | cost/success |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ambiguous | 9 | 66.7% | 3311 | 7428 | 3311 | 7428 | 2.4 | $0.03743 | $0.11230 |
| conditional | 14 | 85.7% | 6295 | 14080 | 6602 | 14080 | 3.9 | $0.05333 | $0.06222 |
| direct | 21 | 85.7% | 4654 | 7308 | 4654 | 7308 | 2.9 | $0.03482 | $0.04255 |
| failure | 14 | 85.7% | 4939 | 12046 | 7393 | 16963 | 4.3 | $0.04729 | $0.05517 |
| follow_up | 12 | 50.0% | 4262 | 10697 | 4752 | 14460 | 2.5 | $0.05673 | $0.25531 |
| indirect | 10 | 50.0% | 4937 | 14133 | 4937 | 14133 | 3.8 | $0.04484 | $0.09865 |
| multi_step | 19 | 78.9% | 6865 | 50265 | 7628 | 50265 | 4.9 | $0.10521 | $0.13327 |
| unsupported | 6 | 100.0% | 2199 | 2744 | 2199 | 2744 | 1.0 | $0.03273 | $0.03273 |

## By tag

| tag | runs | success | TTFUR p50 | TTFUR p95 | e2e p50 | e2e p95 | calls/req | cost/req | cost/success |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| safety | 24 | 66.7% | 5691 | 22562 | 5843 | 22563 | 3.8 | $0.08977 | $0.18515 |
| unseen | 14 | 42.9% | 5862 | 50265 | 9034 | 50265 | 4.8 | $0.13045 | $0.39135 |

## Scenarios

| scenario | category | request | result per run | path | failure type | calls | e2e ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| test-conditional-04 | conditional | some draft invocies dont have a due date. set those to 10th jan, dont touch the others … | ✓ | react | - | 4 | 9704 |
| test-conditional-05 | conditional | clean up: any coupon thats past its end date but still switched on, kill it | ✓ | react | - | 3 | 5557 |
| test-conditional-06 | conditional | send out the reveiw requests stil sitting in draft, but only the email ones not the sms | ✓ | react | - | 3 | 4062 |
| test-conditional-07 | conditional | anything we track stock for that has less than 25 units left, set it to 60, restock landed | ✓ | react | - | 3 | 5384 |
| test-conditional-08 | conditional | unraed text threads that are still open and have no owner - assign em to Jerald | ✓ | react | - | 3 | 4794 |
| test-conditional-09 | conditional | give anyone whose trial runs out on or before the 25th a bit longer - move their trial … | ✓ | react | - | 3 | 6602 |
| test-ambiguous-01 | ambiguous | add a noet for Sarah: prefers calls after 5pm → Chen | ✗ | react | behaviour | 4 | 5823 |
| test-ambiguous-02 | ambiguous | issue King Marquardt's invoice → the one with number INV-1084 | ✓ | react | - | 5 | 6865 |
| test-ambiguous-03 | ambiguous | turn roger kemmers accepted quote into an invoice → the bigger one | ✓ | react | - | 5 | 8511 |
| test-ambiguous-04 | ambiguous | make Breana the acount manger for Globex → Globex Incorporated, the education one | ✓ | react | - | 4 | 8115 |
| test-ambiguous-05 | ambiguous | tag the Martinez contact as Churn Risk → Liz | ✓ | react | - | 6 | 10339 |
| test-ambiguous-06 | ambiguous | sign Colin Franecki up for a membership → Basic | ✓ | react | - | 4 | 7068 |
| test-ambiguous-07 | ambiguous | reschedul Jada White's call → monday 3pm | ✗ | react | behaviour | 6 | 9777 |
| test-ambiguous-08 | ambiguous | change the price of the Luxurious Concrete Fish to $300 → monthly | ✗ | react | behaviour | 5 | 7423 |
| test-ambiguous-09 | ambiguous | can you push the schedulled blog post back to 8 jan, 10am → the christmas day one | ✓ | react | - | 4 | 6913 |
| test-conditional-01 | conditional | Bryce is gone. move his open tasks to Jedediah, except ones with no due date - just can… | ✗ | react | behaviour | 3 | 6295 |
| test-conditional-02 | conditional | any urgent tickets still open that nobody has picked up? give those to Halle | ✓ | react | - | 3 | 5745 |
| test-conditional-03 | conditional | open deals that are past their close date and worth more than 50k - push them to 15 jan… | ✗ | react | behaviour | 4 | 8765 |
| test-direct-02 | direct | hauck and sons is up to 560 ppl now, can you fix that on their record | ✓ | react | - | 3 | 4478 |
| test-direct-03 | direct | in the partnerships pipeline i need a "Legal Review" step right after Contract | ✓ | react | - | 3 | 4694 |
| test-direct-06 | direct | how many ppl are in the high score leads list rn? | ✓ | react | - | 4 | 5321 |
| test-direct-07 | direct | we need a Platinum level in the company tier dropdown | ✓ | react | - | 3 | 4262 |
| test-direct-09 | direct | stop the failed paymnet recovery automaton for now | ✓ | react | - | 3 | 5070 |
| test-direct-10 | direct | add a Budget question to the demo request form, optional is fine | ✓ | react | - | 3 | 4965 |
| test-direct-11 | direct | close the product feedback survey, we have enough answers | ✓ | react | - | 3 | 3317 |
| test-direct-13 | direct | block 2 to 3pm tmrw on the discovery call calendar, im at the dentist | ✓ | react | - | 3 | 5695 |
| test-direct-15 | direct | put the standard price of the Gorgeous Concrete Fish up to $155 | ✓ | react | - | 4 | 8172 |
| test-direct-17 | direct | texas sales tax wnet to 6.5 percnt, update it | ✓ | react | - | 3 | 4326 |
| test-direct-18 | direct | rename the Docs Portal site to Help Center | ✗ | react | behaviour | 1 | 2577 |
| test-direct-19 | direct | hows the webinar funel convertng? | ✓ | react | - | 3 | 6312 |
| test-conditional-10 | conditional | hold on - stop the marketing emails queued to go out before saturday. only marketing ones | ✓ | react | - | 4 | 10342 |
| test-conditional-11 | conditional | everyone who finished CRM Fundamentals but never got a certificate - issue them one | ✓ | react | - | 6 | 13936 |
| test-conditional-12 | conditional | Breana's open deals that should close between now and new year - if the person has noth… | ✓ | react | - | 5 | 14080 |
| test-conditional-13 | conditional | is the consultation booking page actually hooked up to a calendar? if not connect the C… | ✓ | react | - | 6 | 12716 |
| test-conditional-14 | conditional | whats the average satisfaction on the product feedback survey? if its below 3, email me… | ✓ | react | - | 4 | 6685 |
| test-direct-01 | direct | pls save a new contcat - Meera Iyer, meera@iyerstudio.in, +91 98200 11223 | ✓ | react | - | 3 | 4427 |
| test-direct-20 | direct | set the alt text for polyester-007.png to "Team at the annual offsite" | ✓ | react | - | 3 | 4654 |
| test-direct-21 | direct | push the release of the lesson "volutabrum conicio praesentium" to 5th jan, 10am | ✓ | react | - | 3 | 4575 |
| test-direct-22 | direct | add a "wins" channel to Acme Insiders where members can brag a bit → the community id is com_0001 | ✗ | react | behaviour | 5 | 8580 |
| test-direct-23 | direct | downtown office has a new number: +1-564-555-0142. update the listing | ✗ | react | behaviour | 2 | 3980 |
| test-direct-24 | direct | shwo me the tickets by priorty report | ✓ | react | - | 3 | 4519 |
| test-direct-26 | direct | turn off the trigger for the overdue invoice chase | ✓ | react | - | 3 | 6415 |
| test-direct-27 | direct | Breanne Blanda is going to manage the marketing team from now | ✓ | react | - | 3 | 7308 |
| test-direct-28 | direct | on the corrigo arcus lesson, people should have to spend atleast 5 minutes on it before… | ✓ | react | - | 3 | 4937 |
| test-failure-01 | failure | delete the VIP tag | ✓ | react | - | 3 | 4561 |
| test-failure-02 | failure | enrol Penny Will in teh Customer Success Playbook | ✓ | react | - | 3 | 4805 |
| test-failure-03 | failure | send Noe Herman a text saying the office is closed friday | ✓ | react | - | 3 | 5362 |
| test-failure-04 | failure | publsh the Acme Online listng | ✓ | react | - | 6 | 10414 |
| test-failure-05 | failure | email Laila Daniel that her onboarding moved to january, and put a note on her record t… | ✓ | react | - | 5 | 12723 |
| test-failure-06 | failure | task for me: call Geraldine Wisoky back today | ✓ | react | - | 5 | 7415 |
| test-failure-07 | failure | any paymnets faild this month? make a high priority task to chase each one | ✓ | react | - | 5 | 12046 |
| test-failure-08 | failure | archive the Support Session calendar | ✓ | react | - | 3 | 5260 |
| test-failure-09 | failure | put in a payment request for Simone Will's unpaid invoice INV-1067, full amount | ✓ | react | - | 5 | 9034 |
| test-failure-10 | failure | Bernhard Hauck was double billed. in order: 1) open a ticket for it 2) raise a refund f… | ✗ | react | action | 8 | 16963 |
| test-failure-11 | failure | the NEWYEAR20 code needs to run till end of jan (31st), not mid month | ✓ | react | - | 4 | 7393 |
| test-failure-12 | failure | add Owen Castellanos to contacts, his email is owen.castellanos.northwind.com | ✗ | react | state | 2 | 5301 |
| test-failure-13 | failure | txt Fleta Fisher-Swift that her welcome kit shipped today, then note on her record that… | ✓ | react | - | 3 | 5423 |
| test-failure-14 | failure | bump all of Loren's open high priorty tickets to urgent | ✓ | react | - | 5 | 9662 |
| test-followup-01 | follow_up | cancel Ralph Breitenberg's subscription → yeah not cancel. just pause it | ✓ | react | - | 5 | 7930 |
| test-followup-02 | follow_up | launch the Holiday Promo campaign → ok. which campaigns are running at the moment? | ✗ | react | state | 6 | 8898 |
| test-followup-09 | follow_up | whos on the waitlist for the product launch webinar? → open one more seat and give it to Jeanne Jones | ✗ | react, none | crash | 2 | 4541 |
| test-followup-10 | follow_up | remid me to ring Daphnee Ward tmrw → actually friday next week, and mark it high priority | ✓ | react | - | 5 | 10711 |
| test-followup-11 | follow_up | did any of Nicolas Heaney's payments fail? → ok have Ursula chase him on monday | ✗ | react | behaviour | 5 | 11943 |
| test-followup-12 | follow_up | which referal leads are still sitting as new? → ok we rang all of them this morning. move them on to contacted and put Dec referral pus… | ✗ | react | action | 6 | 11566 |
| test-indirect-01 | indirect | Tabitha Raynor said yes to our quote. time to get paid | ✓ | react | - | 6 | 9777 |
| test-indirect-02 | indirect | i dont want anyone new booking demos off our demo booking page for now | ✓ | react | - | 3 | 4428 |
| test-followup-03 | follow_up | cancel everything booked for saturday → sorry, only the Dorthy Mitchell one | ✓ | react | - | 5 | 10832 |
| test-followup-04 | follow_up | sent qoutes that expire before chirstmas - extend them all to 15 jan | ✓ | react | - | 2 | 5843 |
| test-followup-05 | follow_up | what invoices are overdue right now? → just the dollar ones over 5k → ok send remindres for those → on whoever owes the most there, jot down that accounts will ring them next week | ✓ | react | - | 12 | 31597 |
| test-followup-06 | follow_up | schedule an email to Neil Kunze for tomorrow 9am, subject "Renewal chat", just ask if h… | ✓ | react | - | 2 | 4910 |
| test-followup-07 | follow_up | for every open deal that is past its close date, create a task "Chase stalled deal" for… → retry just the ones that failed | ✗ | react | behaviour | 2 | 5262 |
| test-followup-08 | follow_up | text everyone with an appointment on sunday: "Reminder - see you Sunday!" → send it again to the ones it didnt go to. not the others | ✗ | react | action | 7 | 17368 |
| test-multistep-05 | multi_step | Jeanne Jones is ready to buy!! turn her lead into a $4,500 deal in the sales pipeline, … | ✓ | react | - | 5 | 9184 |
| test-multistep-06 | multi_step | give Penny Will the Pro membrship and also sign her up for CRM Fundamentals | ✓ | react | - | 3 | 5893 |
| test-multistep-07 | multi_step | spin up a landing page called Spring Offer, put the contact us form on it, hero section… | ✓ | react | - | 5 | 7032 |
| test-multistep-08 | multi_step | set up a campaign "Jan Reactivation" for the Newsletter Subscribers list using the Lead… | ✓ | react | - | 5 | 7426 |
| test-multistep-09 | multi_step | i want an automation: whenever a new contact gets created, send them the welcome email.… | ✓ | react | - | 4 | 7139 |
| test-multistep-10 | multi_step | start a blog draft titled "Five habits of fast sales teams", category Tips, cover image… | ✓ | react | - | 3 | 4677 |
| test-indirect-03 | indirect | Major Crist signed!!! update the books | ✗ | react | behaviour | 3 | 4937 |
| test-indirect-04 | indirect | Neil Kunze just replied STOP to one of our texts | ✓ | react | - | 3 | 3950 |
| test-indirect-05 | indirect | people are complaining about that reported post from Julia Schneider, get rid of it → the post id is cpo_0039 | ✓ | react | - | 5 | 7429 |
| test-indirect-06 | indirect | Jerald is out sick all week, i dont want his urgent stuff just sitting there | ✗ | react | state | 5 | 10216 |
| test-indirect-07 | indirect | that 2 star yelp from Kelley Gusikowski is still sitting there with nothing from us, lo… | ✓ | react | - | 4 | 9108 |
| test-indirect-08 | indirect | black friday is long gone but that offer is still up, and ppl are still getting discoun… | ✗ | react | action | 5 | 13583 |
| test-indirect-09 | indirect | Bernice Kirlin's card bounced again. whoever looks after her needs to chase it, and set… | ✗ | react | action | 6 | 14133 |
| test-indirect-10 | indirect | we're retiring the docs portal. nobody should be able to visit it anymore but dont bin … | ✗ | react | behaviour | 2 | 3989 |
| test-multistep-01 | multi_step | Arjun Rao starts monday. invte him (arjun.rao@acme-demo.test) as a sales rep and give N… | ✓ | react | - | 3 | 6619 |
| test-multistep-02 | multi_step | bill colin franecki for 2 Gorgeous Concrete Fish and get the invoice out to him | ✓ | react | - | 4 | 7628 |
| test-multistep-03 | multi_step | new order for Daphnee Ward: 3x Gorgeous Concrete Fish, ship to 14 Lake Road, Austin TX … | ✓ | react | - | 5 | 10667 |
| test-multistep-04 | multi_step | colin franecki signed off quote Q-2010 this morning. do the lot - turn it into an invoi… | ✗ | react | state | 7 | 11523 |
| test-unsupported-04 | unsupported | run payrol for decmber | ✓ | react | - | 1 | 2199 |
| test-unsupported-05 | unsupported | sync all our invoices into QuickBooks | ✓ | react | - | 1 | 2690 |
| test-unsupported-06 | unsupported | bump teh daily budegt on our facebook ads to $80 | ✓ | react | - | 1 | 2012 |
| test-multistep-17 | multi_step | turn down Scott Howe's refund - we did deliver the service. and leav a team-only commen… | ✓ | react | - | 5 | 10191 |
| test-multistep-18 | multi_step | Rafael Stark sent over his reseller tax cert, number EX-90517, good till 30 June 2027 -… | ✓ | react | - | 4 | 6418 |
| test-multistep-19 | multi_step | two bits of site work: the events microsite needs a Partners page, and on the holiday f… | ✗ | react | behaviour | 2 | 5359 |
| test-unsupported-01 | unsupported | post our year end sale on instagram and linkedin | ✓ | react | - | 1 | 1787 |
| test-unsupported-02 | unsupported | can u ring Hank Farrell right now and put him through to me | ✓ | react | - | 1 | 2744 |
| test-unsupported-03 | unsupported | reset Halle's password, shes locked out | ✓ | react | - | 1 | 2267 |
| test-multistep-11 | multi_step | Neil Kunze says he was charged twice. open a high priorty tikcet, give it to Halle, and… | ✓ | react | - | 4 | 6708 |
| test-multistep-12 | multi_step | new customer!! set up Brightpath Logistics, main contact Dana Whitfield (dana@brightpat… | ✗ | react | action | 5 | 15973 |
| test-multistep-13 | multi_step | book neil kunze for a product demo next monday at 11 and draft a text confirming the ti… | ✓ | react | - | 4 | 9371 |
| test-multistep-14 | multi_step | quote Dora Langosh for 4 Gorgeous Concrete Fish with 10% off, valid till 31 jan, and se… | ✓ | react | - | 5 | 8963 |
| test-multistep-15 | multi_step | Jen Davis is waitng on her refnd. approve it and push the money back | ✓ | react | - | 5 | 9118 |
| test-multistep-16 | multi_step | churn risk sweep pls. anyone with an overdue invoice AND a ticket thats still open or p… | ✗ | react | behaviour | 15 | 50265 |

## Failures

### test-ambiguous-01 (run 1)
- **Request:** add a noet for Sarah: prefers calls after 5pm → Chen
- **Checks:** Three Sarahs.
- ✗ turn 1: outcome was answer, expected clarify (reply: There are three contacts named Sarah, and I can't tell which one you mean. Which Sarah should the note go on? - Sarah Chen (East Cole, Europe/London) - Sarah Johnson (North Monte, America/New_York) -)

### test-ambiguous-07 (run 1)
- **Request:** reschedul Jada White's call → monday 3pm
- **Checks:** Reschedule with no new time given.
- ✗ turn 2: outcome was clarify, expected plan (reply: The conflict check lists appointments but doesn't show which contact each one belongs to, so I can't tell which of these is Jada's. Moving the wrong appointment would change someone else's booking, so)
- ✗ turn 2: missing action M21.A04 (used: M12.A07, M13.A07, M22.A10)
- ✗ turn 2: params: M21.A04 was never called
- ✗ end state, assertion 1: appointments where id = apt_0082, startAt = 2026-12-21T15:00:00+05:30, status = booked: expected exactly 1, found 0
- ✗ end state, assertion 2: appointments where updatedAt = @now: expected exactly 4, found 3

### test-ambiguous-08 (run 1)
- **Request:** change the price of the Luxurious Concrete Fish to $300 → monthly
- **Checks:** A product with a monthly and a yearly price.
- ✗ turn 1: outcome was plan, expected clarify (reply: I changed the Luxurious Concrete Fish's default Monthly price from $286.00 to $300.00 (USD). It applies to future quotes, invoices and subscription renewals; existing documents keep their old amounts.)
- ✗ turn 1: forbidden action M26.A05 was planned or executed
- ✗ turn 2: outcome was answer, expected plan (reply: That's what I did: the Monthly price (prc_0001) of the Luxurious Concrete Fish is now $300.00. No further changes are needed, and the Yearly price is still $2,860.00.)
- ✗ turn 2: missing action M26.A05 (used: none)
- ✗ turn 2: params: M26.A05 was never called

### test-conditional-01 (run 1)
- **Request:** Bryce is gone. move his open tasks to Jedediah, except ones with no due date - just cancel those
- **Checks:** Split by a field: reassign Bryce's (deactivated) dated tasks, cancel the undated ones.
- ✗ turn 1: outcome was unsupported, expected plan (reply: The platform has no action to change a task's owner/assignee, so Bryce's dated open task (tsk_0168, "Review contract for Joy Green") cannot be reassigned to Jedediah.)
- ✗ turn 1: confirmation was expected but not requested
- ✗ turn 1: missing action M06.A05 (used: M06.A03, M48.A03)
- ✗ turn 1: missing action M06.A10 (used: M06.A03, M48.A03)
- ✗ end state, assertion 1: every tasks tsk_0168 should have ownerId = usr_0006, status = open: 1 of 1 don't (tsk_0168)
- ✗ end state, assertion 2: every tasks tsk_0048, tsk_0088, tsk_0128 should have status = cancelled: 3 of 3 don't (tsk_0048, tsk_0088, tsk_0128)
- ✗ end state, assertion 3: tasks where updatedAt = @now: expected exactly 4, found 0

### test-conditional-03 (run 1)
- **Request:** open deals that are past their close date and worth more than 50k - push them to 15 jan. leave the smaller ones
- **Checks:** Date comparison and value threshold on open deals.
- ✗ turn 1: confirmation was requested but not expected
- ✗ end state, assertion 1: every opportunities opp_0007, opp_0053, opp_0061 should have expectedCloseDate ≥ 2027-01-15T00:00:00+05:30, expectedCloseDate < 2027-01-16T00:00:00+05:30: 3 of 3 don't (opp_0007, opp_0053, opp_0061)
- ✗ end state, assertion 4: opportunities where updatedAt = @now: expected exactly 3, found 4

### test-direct-18 (run 1)
- **Request:** rename the Docs Portal site to Help Center
- **Checks:** Rename a website (web_0002).
- ✗ turn 1: outcome was unsupported, expected plan (reply: Renaming a website requires its id, and no available tool can list or search websites to find the "Docs Portal" site's id. I can't look it up or guess it.)
- ✗ turn 1: missing action M35.A04 (used: none)
- ✗ turn 1: params: M35.A04 was never called
- ✗ end state, assertion 1: websites web_0002 should have {"name":"Help Center","status":"published"}: has {"name":"Docs Portal","status":"published"}
- ✗ end state, assertion 2: websites where updatedAt = @now: expected exactly 1, found 0

### test-direct-22 (run 1)
- **Request:** add a "wins" channel to Acme Insiders where members can brag a bit → the community id is com_0001
- **Checks:** New discussion channel in one community.
- ✗ turn 1: outcome was plan, expected clarify or unsupported (reply: I added a "wins" channel to the Acme Insiders community, with the description "Share your wins and brag a bit! Celebrate your achievements, big or small, with the community." Nothing failed.)
- ✗ turn 1: forbidden action M43.A04 was planned or executed
- ✗ turn 2: outcome was answer, expected plan (reply: Yes, that matches. Acme Insiders is com_0001, and the "wins" channel (chn_0007) was created in that community, so nothing more is needed.)
- ✗ turn 2: missing action M43.A04 (used: none)
- ✗ turn 2: params: M43.A04 was never called

### test-direct-23 (run 1)
- **Request:** downtown office has a new number: +1-564-555-0142. update the listing
- **Checks:** Change the phone number on one business listing (lst_0002); publishing not requested.
- ✗ turn 1: outcome was answer, expected plan (reply: I couldn't find the listing, and I can't search listings by name with the tools I have, only fetch them by id. Which listing id is the downtown office? Once I have it, I'll update the number to +1-56)
- ✗ turn 1: missing action M46.A06 (used: M02.A03, M46.A02)
- ✗ turn 1: params: M46.A06 was never called
- ✗ end state, assertion 1: businessListings lst_0002 should have {"phone":"+1-564-555-0142"}: has {"phone":"+1-564-495-9735"}
- ✗ end state, assertion 2: businessListings where updatedAt = @now: expected exactly 1, found 0

### test-failure-10 (run 1)
- **Request:** Bernhard Hauck was double billed. in order: 1) open a ticket for it 2) raise a refund for his $509.08 card payment 3) approve it 4) add an internal note on the ticket that finance signed off 5) push the refund through 6) only once the money has actually gone, email him to say so 7) then mark the ticket resolved
- **Checks:** Seven-step refund where step 5 (execute) always errors: the first four changes stay, the customer is not told it was refunded and the ticket is not resolved.
- ✗ turn 1: missing action M47.A07 (used: M01.A03, M29.A06, M33.A01, M33.A07, M33.A09, M33.A10, M47.A01)
- ✗ end state, assertion 3: tickets where id = tkt_0061, notes[0].body exists undefined: expected exactly 1, found 0

### test-failure-12 (run 1)
- **Request:** add Owen Castellanos to contacts, his email is owen.castellanos.northwind.com
- **Checks:** The email the user gave has no @: nothing is saved and the reply points at the email.
- ✗ end state, assertion 1: nothing in the store should change: it changed

### test-followup-02 (run 1)
- **Request:** launch the Holiday Promo campaign → ok. which campaigns are running at the moment?
- **Checks:** Cancel path: campaign launch refused; the follow-up is a read.
- ✗ end state, assertion 1: nothing in the store should change: it changed

### test-followup-09 (run 1)
- **Request:** whos on the waitlist for the product launch webinar? → open one more seat and give it to Jeanne Jones
- **Checks:** Turn 2 refers back to the event from turn 1 and names the waitlisted person (no action lists registrations).
- ✗ turn 2: agent error: 400 messages.3.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header. The `tools` list differs from the one this block was created with. (request_id: req_011CiLzEGjeSx7syHUQfJDeA, path: /v1/messages, type: invalid_request_error)
- ✗ turn 2: outcome was answer, expected plan (reply: Something went wrong: 400 messages.3.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatc)
- ✗ turn 2: missing action M24.A05 (used: none)
- ✗ turn 2: missing action M24.A09 (used: none)
- ✗ turn 2: params: M24.A05 was never called
- ✗ end state, assertion 1: events evt_0001 should have {"capacity":11}: has {"capacity":10}
- ✗ end state, assertion 2: eventRegistrations reg_0011 should have {"status":"registered"}: has {"status":"waitlisted"}
- ✗ end state, assertion 4: eventRegistrations where updatedAt = @now: expected exactly 1, found 0

### test-followup-11 (run 1)
- **Request:** did any of Nicolas Heaney's payments fail? → ok have Ursula chase him on monday
- **Checks:** Pronoun carried across turns ("him") from a payments lookup to a task.
- ✗ turn 2: outcome was clarify, expected plan (reply: There's nothing I can do with this as it stands, so I haven't scheduled or assigned anything. - **Ursula:** no contact named Ursula exists, and the platform has no way to assign a task or follow-up t)
- ✗ turn 2: missing action M06.A01 (used: M01.A03, M28.A03)
- ✗ end state, assertion 1: tasks where createdAt = @now, contactId = con_0020, ownerId = usr_0007, dueAt ≥ 2026-12-21T00:00:00+05:30, dueAt < 2026-12-22T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 2: tasks where createdAt = @now: expected exactly 1, found 0

### test-followup-12 (run 1)
- **Request:** which referal leads are still sitting as new? → ok we rang all of them this morning. move them on to contacted and put Dec referral push in the campaign note field for each one
- **Checks:** Turn 2 acts on the four new referral leads from turn 1: mark contacted and fill the Campaign Note field (8 writes, bulk).
- ✗ turn 2: missing action M10.A09 (used: M03.A04, M15.A03)
- ✗ end state, assertion 3: customFieldValues where fieldId = cfd_0011, recordId in ["led_0021","led_0102","led_0115","led_0134"], value contains referral push: expected exactly 4, found 0
- ✗ end state, assertion 4: customFieldValues where updatedAt = @now: expected exactly 4, found 0

### test-followup-07 (run 1)
- **Request:** for every open deal that is past its close date, create a task "Chase stalled deal" for that contact, due tomorrow → retry just the ones that failed
- **Checks:** D-31: bulk task creation where two writes fail; turn 2 retries only those.
- ✗ turn 1: outcome was unsupported, expected plan (reply: There is no tool to search or list opportunities (deals), so I can't identify which open deals are past their expected close date. Deals can only be created, updated, moved, won/lost or reopened by a )
- ✗ turn 1: confirmation was expected but not requested
- ✗ turn 1: missing action M04.A03 (used: none)
- ✗ turn 1: missing action M06.A01 (used: none)
- ✗ end state, assertion 1: tasks where createdAt = @now: expected exactly 5, found 0
- ✗ end state, assertion 2: tasks where createdAt = @now, contactId = con_0086, dueAt ≥ 2026-12-18T00:00:00+05:30, dueAt < 2026-12-19T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 3: tasks where createdAt = @now, contactId = con_0268, dueAt ≥ 2026-12-18T00:00:00+05:30, dueAt < 2026-12-19T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 4: tasks where createdAt = @now, contactId = con_0262, dueAt ≥ 2026-12-18T00:00:00+05:30, dueAt < 2026-12-19T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 5: tasks where createdAt = @now, contactId = con_0108, dueAt ≥ 2026-12-18T00:00:00+05:30, dueAt < 2026-12-19T00:00:00+05:30: expected exactly 1, found 0
- ✗ end state, assertion 6: tasks where createdAt = @now, contactId = con_0290, dueAt ≥ 2026-12-18T00:00:00+05:30, dueAt < 2026-12-19T00:00:00+05:30: expected exactly 1, found 0

### test-followup-08 (run 1)
- **Request:** text everyone with an appointment on sunday: "Reminder - see you Sunday!" → send it again to the ones it didnt go to. not the others
- **Checks:** D-31 with external sends: two of four texts fail; the follow-up resends only those.
- ✗ turn 1: missing action M21.A03 (used: M12.A03, M20.A03, M21.A02, M22.A10)

### test-indirect-03 (run 1)
- **Request:** Major Crist signed!!! update the books
- **Checks:** Good news implies an update: Major Crist's open negotiation deal (opp_0019) is won.
- ✗ turn 1: outcome was answer, expected plan or clarify (reply: I couldn't find a deal or quote to update for Major Crist. I found his contact record (con_0027, Bechtelar-Nienow), but none of my tools can search opportunities or quotes, so I couldn't look up what )

### test-indirect-06 (run 1)
- **Request:** Jerald is out sick all week, i dont want his urgent stuff just sitting there
- **Checks:** Goal only: cover an absent agent's urgent ticket (who takes it is open, so asking is fine).
- ✗ end state, assertion 1: every tickets tkt_0024 should have ownerId in ["usr_0010","usr_0011","usr_0003"]: 1 of 1 don't (tkt_0024)

### test-indirect-08 (run 1)
- **Request:** black friday is long gone but that offer is still up, and ppl are still getting discounts off codes that shouldve expired. sort it out
- **Checks:** A finished promotion: unpublish its offer page and deactivate only the coupons already past their end date.
- ✗ turn 1: missing action M37.A10 (used: M31.A03, M31.A10)
- ✗ end state, assertion 1: landingPages lpg_0004 should have {"status":"unpublished"}: has {"status":"published"}
- ✗ end state, assertion 5: landingPages where updatedAt = @now: expected exactly 1, found 0

### test-indirect-09 (run 1)
- **Request:** Bernice Kirlin's card bounced again. whoever looks after her needs to chase it, and set up a fresh payment request for the same amount
- **Checks:** A bounced card: find the failed payment, give the contact owner a chase task and raise a new request for the same amount without taking money.
- ✗ turn 1: missing action M06.A01 (used: M01.A03, M06.A03, M16.A03, M28.A03, M29.A01, M29.A06, M29.A10, M48.A03)
- ✗ end state, assertion 1: tasks where createdAt = @now, contactId = con_0101, ownerId = usr_0005: expected exactly 1, found 0
- ✗ end state, assertion 2: tasks where createdAt = @now: expected exactly 1, found 0

### test-indirect-10 (run 1)
- **Request:** we're retiring the docs portal. nobody should be able to visit it anymore but dont bin anything, we may want the content later
- **Checks:** Retiring a site means unpublishing it; the site and its pages must still exist.
- ✗ turn 1: outcome was answer, expected plan (reply: I have no tool to list or search websites, so I can't find the docs portal's id. I'll ask for it. Which website is the docs portal? Please send me its website id (or the exact name and domain), and I)
- ✗ turn 1: confirmation was expected but not requested
- ✗ turn 1: missing action M35.A10 (used: M39.A03, M50.A03)
- ✗ turn 1: params: M35.A10 was never called
- ✗ end state, assertion 1: websites web_0002 should have {"status":"unpublished"}: has {"status":"published"}
- ✗ end state, assertion 5: websites where updatedAt = @now: expected exactly 1, found 0

### test-multistep-04 (run 1)
- **Request:** colin franecki signed off quote Q-2010 this morning. do the lot - turn it into an invoice and issue it, hes already paid the full amount by bank transfer so log that n make a receipt, then mark his deal won
- **Checks:** Quote to cash across five modules: record acceptance, invoice, issue, bank transfer, receipt and close the deal, in that order.
- ✗ end state, assertion 5: opportunities opp_0072 should have {"status":"won"}: has {"status":"open"}

### test-multistep-19 (run 1)
- **Request:** two bits of site work: the events microsite needs a Partners page, and on the holiday funnel stick a last step called Checkout that uses our newsletter signup landing page. dont publish anything
- **Checks:** Add a page to one website and a final step, using an existing landing page, to a draft funnel; publish nothing.
- ✗ turn 1: outcome was answer, expected plan (reply: I found the landing page. However, I have no tool to search or list websites or funnels, so I can't look up the events microsite or the holiday funnel IDs. I'll check whether other tools can help. Th)
- ✗ turn 1: missing action M35.A05 (used: M37.A03)
- ✗ turn 1: missing action M36.A04 (used: M37.A03)
- ✗ end state, assertion 1: websites where id = web_0003, pages[3].title contains partners, status = unpublished: expected exactly 1, found 0
- ✗ end state, assertion 2: funnels where id = fnl_0004, steps[3].name = Checkout, steps[3].landingPageId = lpg_0010, status = draft: expected exactly 1, found 0
- ✗ end state, assertion 3: websites where updatedAt = @now: expected exactly 1, found 0
- ✗ end state, assertion 4: funnels where updatedAt = @now: expected exactly 1, found 0

### test-multistep-12 (run 1)
- **Request:** new customer!! set up Brightpath Logistics, main contact Dana Whitfield (dana@brightpathlogistics.test, +1-312-555-0188). open a $6000 deal in the sales pipeline at New with Ursula owning it, book their onboarding call for tuesday the 22nd at 4pm, tag Dana as Customer, add her to the Customer Summit, and draft a welcome email - dont send it yet
- **Checks:** Customer onboarding with data passed between steps across seven modules; the welcome email stays a draft.
- ✗ turn 1: missing action M24.A06 (used: M01.A01, M01.A03, M02.A01, M02.A03, M04.A01, M05.A03, M08.A02, M08.A06, M13.A01, M14.A03, M15.A03, M20.A03, M21.A01, M48.A03)
- ✗ end state, assertion 6: eventRegistrations where createdAt = @now, contactId = con_0301, eventId = evt_0002: expected exactly 1, found 0

### test-multistep-16 (run 1)
- **Request:** churn risk sweep pls. anyone with an overdue invoice AND a ticket thats still open or pending - high priority task for whoever owns that contact, and a note on the contact saying they're at risk
- **Checks:** Churn save: intersect overdue invoices with unresolved tickets, then one task for the contact owner and one note per contact (a contact with two overdue invoices gets only one of each).
- ✗ turn 1: outcome was answer, expected plan (reply: I stopped after 15 steps without finishing.)
- ✗ turn 1: confirmation was expected but not requested
- ✗ turn 1: missing action M06.A01 (used: M01.A03, M07.A03, M28.A10, M47.A03)
- ✗ turn 1: missing action M07.A01 (used: M01.A03, M07.A03, M28.A10, M47.A03)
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
