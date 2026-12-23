# MASTERPLAN: intern sandhed (SSOT)

> **Tre lag (ejer 23/11, #8584):** MASTERPLAN = intern sandhed · roadmappet i spillet = spillerrettet (Planlagt = ja + issue + dato; idéer til afstemning) · [NOW.md](NOW.md) = dagen. OneDrive-tavlen = visning for opdateringen 21/12 (tidligere #8600-artifact); #8584 = beslutningsdagbog; tavlen #7911; ledger #7495. Historik står i git-loggen, ikke her.
> **Hvert punkt:** issue · ejer (ejer/Claude/Codex) · dato · status. Rækkefølgen er ejer-godkendt (4/11, 8/11, 19/11, 23/11); flyt kun op/ned med ejerens ja.
> **Fjern-reglen (ejer 16/11 + 19/11, #8230):** et punkt må kun fjernes, hvis det samtidig står på roadmappet med horisont, i docs/I_GANG.md eller er lukket med bevis. Plan-hul-tjek hver mandag: `scripts/plan-gap-audit.mjs`.

**Status-ord:** idé · design · byg · PR · klar (venter merge) · merget · live · slukket · venter ejer · overskredet.

## Rammer (ejer 4/11 + 8/11, roller 23/11)

- **Mål:** bæredygtig forretning: stabil database, lavere udgifter, mere indtjening, flere og mere loyale brugere (mål 31/12 i [GROWTH_STACK](GROWTH_STACK.md)). **Til dørs først:** det halvbyggede går før nyt. **Fejl** (live og forkert) rettes uden go; alt nyt kræver ejerens go.
- **Udgivelse januar 2027** når: ingen alvorlige fejl (ejer vurderer), et sæsonskifte uden nedbrud, Pro 2.0 live; dato meldes da.
- **Færdig** = bygget, merget, tændt, synligt, gammelt væk, Hjælp + patch note (8 Til dørs-krav). Byggestoppet er slukket (ejer 25/11, #8729): ingen godkendelsesliste; ejeren beslutter retning og nye spor. Nyt prøves bag slukket kontakt før tænding.
- **Merge og tænding:** én session ad gangen; klare PR'er merges samme dag, Til dørs-bevis inden 24 t. Tænding = bevis i prod + patch note + Hjælp + roadmap + issue lukket; tænde-blok kl. 07. **Dommer (ejer 30/11, #8944):** før tænd-kort for motor, træning og penge dømmer en uafhængig dommer, normalt Opus; Fable kun efter [AI_CHANNEL_ROUTING](AI_CHANNEL_ROUTING.md), også hvor punkter nedenfor siger Fable.
- **Roller:** Claude (PC1) merger og koordinerer, 1-3 laner · Codex er uafhængig reviewer på GitHub og bygger, når ejeren vil (maks 3 samtidig, højst 2 der bygger) · ejeren beslutter, tester, tænder og betaler.
- **Doktrin:** spilleren ser det, spillet regner på. Styrke straffes aldrig. Én rytter, ét løb pr. løbsdag. Simulér før ship. Gulv ≠ godkendt mål. Synlige ratings falder ikke uden ejeren. Én motor; revision/flag er ejer-gated.
- **Rutiner:** rapport → issue + svarudkast; ejeren poster. Hver tænding: patch note, EN/DA Hjælp ved mekanik, registry/status. Nyt i kernefunktioner → mail til tidligere spillere (kun samtykke).

## Roadmap pr. måned (ejer 17/12, #9136; går forud for ugerne herunder)
Nye løfter gælder en måned, ikke en uge.
- **December:** aldring #8531 (højt prioriteret) · ungdomsfelter #8931 · film og taktik #6350 #8045 #7884 · bjergudbrud #6912 (dømt senest 25/12, ellers næste skifte) · ny planlægningsside #8419+#8781 (ét punkt) · første dage #8939+#8084 (ét punkt) · patch notes-siden #8449 · hvis-så #5574 + opgaveskift #7417 · spejdet viden ved køb #8024 (leveret 19/12) · Hjælp #6242 #7331.
- **Januar:** kort pr. rytter #5101 (helst før sæsonpausen) · design-løft #8737 + farveblind #7988 (efter TASTE) · advarsel før lås #7866 · dashboard #6522 · Android #6584 · de langsomste sider #6917.
- **Februar:** præmiepenge i ungdomsløb #8829. **Idé:** #8282 #5113 #8085 #5950 #7892 #5074 #5238 #3813.

**[Status 21/12](MASTERPLAN-2026-12-21.md) · Codex #8230** · Løbsstart #9667 · 22/12 #9674 #2840 #9618 · 23/12 #9431 #8531 · S7 #9164 #8852 #9675 #9566 #8810 · 26/12 #9258.
Plan og afhængigheder · #9432 #9503 #9312 #9668 #6182 #7880 #7864 #3374 #9419 #8090 #7211 #9669 #9673 #9676 #9390 #9640 #9670 #9680 #8476 #3466 #9681 #9677 #7716 #9671 #9672 #9678 #9082 #7327 #9083 #6583.

## Prioritering 30/11 efter pejlemærker (ejer, #8719; går forud)
Pejlemærker, vigtigst først: nye spillere · tilbagevendende · onboarding · hjælp · kommunikation · markedsføring · gameplay-loop · holde det vi lover · uden nedbrud · uden fejl · sjovt spil.
- **1/12:** annoncer starter (#8817) efter UTM-test (#3796) og små tekster (#8430) · ubesvarede spillerbeskeder (#8086/#6476), ejeren sender selv · mail-døgngrænse (#8957): bliv på gratis-plan, kampagner fordeles over døgn.
- **Tor 3/12:** W1 v2 + ugeblokke #8549 + rotation #8548 for alle, hvis beta er ren · motorpakke #7644 (G19 mulighed C) + #8799 · Financial Fairplay med moms #4511 forrest.
- **Uge 49:** wireframe første-dags-pakke (#1140) · SEO-forside #5249 · målinger hastighed #8945/#8568 #9020-#9024 · #8458 · #8696 · 1.000-rækker #8926/#8927 · forkert info #6935 · Postgres #6528 (ejer vælger tidspunkt).
- **Uge 50:** første-dags-pakken bygges (#8429, dag 2 #6919/#6291) · Hjælp-svarrunde (#7320 #7319 #6241 #6125) · XP #8545 (med aldring: én måling, én dom) · gammel planlægningsside lukkes (#8024: regel B, købet bevarer din viden).
- **Uge 51:** Pro 2.0 byg (+ januar uge 1). **Man 7/12:** secrets-rotation #7029 (ejer til stede).
- **Uafklaret 29/11:** akademirytter uden hold (Sentry AW) · stash-arkiv.
- **Idé uden dato:** #961 #1833 #3984 #7708 #7715 #8784 #8782 #6519 #6520 #6521 #5106 #4957 #4620 #3463. **Droppet:** #6950.

## Luft i planen 30/11 (ejer, ét punkt ad gangen)
Uge 49: #7644 #8824 #8458 + akut træning 5 pr. dato (#8915) · uge 51: #1833 #7096 · idé: #7715. Leveret efter prod-bevis: #8604 #7645 #8189 #8343 #8609 #8857 #8386 #6490.

## Rangering søndag 29/11 (ejer, ét punkt ad gangen, #8719; går forud for ældre lister herunder)

- **PR-bunken i dag (én ad gangen):** #8745 · #8734 · #8692 (afstemt, vagt mod nyeste main) · #8679 (tør kørsel → ejer-tal) · #8843 sidst. Billede-go: #8859 · #8670 · #8740 · #8743 · #8701. Mail 1+2 slås sammen (#8883). #8827 rettes sammen med ejeren. #8765 lukkes (afløst). CodeQL-fund som lille spor.
- **Uge 49:** #8824 · Infisical-sync #8879 · menu #8832. **Uge 50:** #1833.

## Denne uge: uge 48 (23.-29/11)

**Faste datoer**
- **man 23/11 · træning live (ejer):** programfælden #8608 · live (#8622) · saldoen #8357 · live (#8466) · ugeblokke #8549 · PR #8601 Fable godkendt m. bemærkninger, ejer "merge" bag slukket kontakt; før tænding: fund A (pas to gange) + regel B (lås i skadesfelt flyttes til første raske felt) · Claude · rotation #8548 · PR #8624 + #8625 stables på #8601 · Claude (Codex nede) · `training_week_priority` · ejer tænder.
- **Træning først (ejer 23/11):** I dag, Rapport, Program og Udvikling færdige før nyt; siderne må kun blive samme eller bedre (paritet #8631). Én linje pr. rytter, egne kolonner, **ingen forkortelser** #7947 · Claude-spor. Ingen skjult holdplan (fast træning pr. rytter, overgang = dagens træning) #8026 · design + Fable før byg. **Med #7947 (start 25/11, Codex):** #8688 #8684 #8607 #8685 #8686 (egen fane) #8690 · #8689 (kun forventet hårdhed, billede først). #8687 nu · Codex.
- **tir 24/11:** S6-kalender #5841 · Claude.
- **tor 26/11** · ejer + Claude: kontraktloft #7138 først · prøveskifte #7325 · mail 1 #8619 · AI-hold #8614 · **træning live** (W1, rotation, #8549, #8678; #7947) · motor #8189 #4596 #7645 · #8081 · patch notes-siden #8449 (Codex). Ejer 25/11: byggestop slukket (#8729), design-løft #8737.
- **før 28/11 · skiftets rester** · Claude/Codex · byg + prøvekørsel: **automatisk oprykning i stedet for Graduation Day #7323** (junior→U23 ved 19, U23→senior ved 23; fuld trup = ryk op alligevel, ingen nye køb over loftet; salg fortsætter; ejer 24/11) · **lofter 30/30/30, maks 60 #8034** · **bestyrelsen efter pause #8100** (ejer 24/11) · skader nulstilles #5865 · aldring #8522 (tændt) · aftenafregningen #6490 + deploy-vindue #8422 · ungdom #6882 (tre trupper, intet akademi) · trupstørrelser #7490 · seniortrup-optag #8605 (med #8668) · kontraktloft #7138/#8691: Codex undersøger, ejer torsdag.
- **Efter skiftet, ejerens rækkefølge 24/11** (afslut startet → designet → nyt): 1 rotation #7456 (beta 24/11) · 2 solgte ryttere #7455 · 3 taktik på telefon #8386 · 4 bjergudbrud #6912 · 5 træthed og tidsgrænse #7715 · 6 aftenkørsel #6490 · 7 stabilitet #6917 · 8 Android #6584 · 9 kort pr. rytter #5101 · 10 selektion #7645 · 11 #7866 · 12 #8458 · 13 #8419 · 14 #8024 · 15 #8440 · 16 #8592 · 17 #8545 · 18 #7986. Brænder i dag: prognosefald #8604 + gammel score/løbsudvikling #8476 (Claude 24/11).
- #6528 før 28/11 · moms #4511 fre 27/11.
- **lør 28/11 · S6 starter** · Claude · bevis på skiftedagen.
- **søn 29/11 · mail 2** "S6 er i gang" #8619 · ejer godkender tekst + modtagerantal · kræver aktiv S6 og synlig kalender.

**1. Til dørs og åbne PR'er** (Claude merger på ordret "merge")
- **Prioriteringssession 23/11** (#8584 runde 1+3): denne uge #8024, #8100 (før 26/11), motorpakke #7645 + #7644 + #7715, #7137 rangliste, #7866 + #8458, #8419, akademi A (#8060, ejer tænder), #8034 (prøv til S6-start), #7455 + #7986, #6490, #6584, #8073 sidegennemgang (+ #8585, #8324), lofter + hybrid kortlægges · Claude/Codex. Nej/fjernet: #8576 karrierefase, startliste-rutematch (ratings bliver), Udviklingsscore B + catch-up (#8359).
- Prod-bevis + rapport A's ejer-tjek tages af Claude/Codex (ejer 25/11); ejeren ser kun afvigelser: #8611 #7962 #7861 #7859 #7862 #8400 #7627 #8608 #8546.
- Discord-kanalen mod issues + spørgeliste · uge 48.

**2. Roadmap og planer** ("ellers skubbes alt")
- Roadmap-model, 15 kategorier, faste tidspunkter #8616 · Codex G → ejer kategori for kategori · PR, 38 ejer-spørgsmål. Fire nye spillerønsker som Idé i G's SQL; bygges ikke denne uge.
- MASTERPLAN i 3 lag #7631 · Claude · PR, ejer læser før merge. #8600 punkt 15-65 sorteres · ejer + Claude · uge 48.
- Plan-sync og til dørs-værktøjer (Codex K): artifact fra MASTERPLAN #7631 · roadmap-vagt #7630 · rest af #6205 · til dørs-tavlen #7632 · delingstjek #7629 · #8001 · #7440 · Codex · kø.
- Roadmappet 19/11: 24 idéer til afstemning + 3 lovede; flyt kun efter ja pr. punkt · indgår i G. Ugeplan D · Codex · kø (sidst).
- Roadmap-invitation: patch note + Discord "Stem på det næste" + link i mail 29/11 + dashboard-kort med 3 idéer + #6958 · Codex · efter G.

**3. Marketing, fastholdelse, nye spillere** ("uden spillere er der intet spil")
- Tracking før annonce (ejer 23/11): #8621 + #8629 live, #8623 ejer "merge" · penge pr. kampagne (Pro-køb med kampagne, udgiftstabel, PostHog "Kampagner") · Codex N3.
- Annonce Facebook DK 500 kr. · ejer starter efter egen testtilmelding · **stop-grænse 50 kr. pr. ny aktiv spiller** (dag 3; over = pause + ejer). Mails 26/11 + 29/11 løftes til best practice #8396 · Claude-spor.
- Gratis kanaler + Google-sider #5249 · Codex · byg 25/11.
- Første oplevelse + alle mails (Codex I): forside, oprettelse, mails, første session · Codex · kø (rapport). Første dage #8084 · forsiden #8431 · login #8428 · små tekster #8430 · byg.
- Comeback uden bestyrelsesdom #8100 · merget (#8675), prod-bevis #7829.
- Mailrytme (ejer 23/11): nyhedsmail hver 2. uge + ved store nyheder; maks 3/md pr. person; samtykke, afmelding med ét klik, måling.

**4. Kernefunktioner til dørs** (ejer 23/11, ordret; loftet rangeret 4/11; **Forstå løbet #7716 før #6110**)
- **Motor og løbsfilm:** motor-dom #6649, #6940, #6299, #7290 · Claude (Fable) · tor 26/11 (favoritmåling Codex 25/11). Selektion #7645 (A først) · ejer vælger mulighed 1/2. Nedkørsler #7644 · bjergudbrud #6912 · #7899 · #7902 · tidsgrænse ved træthed #7715 · slukket · tor 26/11. Tidsstempling #6350 · design. Realisme-gaten #7588 PR 4-6 · næste motorsession (ejer 23/11). Årsag til alt: #7714, #7725-#7730, #7754. Samleliste #7260; plan: [RACE_ENGINE_PLAN](RACE_ENGINE_PLAN.md).
- **Løbsside v6:** live 21/11 · prod-bevis + luk · #8343, #8355, #8287.
- **Taktik:** ændringerne gennemgås med ejeren. Træthed pr. indstilling #7638 · indsatskortet #5101 (mockup først) · delt kaptajn #7326 · #7266 · #7557 · trøjejagt #7855 (prod-bevis) · holdplaner #8013.
- **Udvikling 2.0 #6110 og træning:** XP live; søndagsjob #7685 · XP fra P 1-99 #8545 (ejer 23/11: torsdag 26/11) · træthed nu #7801/#7982 (prod-bevis; #7536 forklaret) · træningssiden #7947 (skitse #8248) · Træn nu-øjeblikket #8363 · #3924 · bagefter #2798 og #3564; #3813 og #5238 med · Claude/Codex.
- **Akademi** aldersgruppe #6944 · **planlægning** #8419, #8420, #8306 · **patch notes-siden** #8449 · Codex · byg. Spillernes rettelser og ønsker tages stilling til.
- **Codex-kø fra 19/11 (#8374):** #8425 · #8428-#8430 · #6850 · #7233 · dashboard #8448 → #8019 → #8447 · UX #8434-#8442 · farveblind #7988 (lovet) · dashboard C #8300 når #8448 har en uges data · Codex · kø efter G-P.

**5. Drift**
- Supabase målt read-only (Codex L) → første besparelser · ejer ser live før sletning, intet uden arkiv. Plan v3 #7659: #7663 · ranglisten #7664 → #8003 · Codex · 25/11.
- Sentry-rodårsager (Codex M): små PR'er; motor/træning = Fable · uge 48. Flag-løkke #8660 · Codex.
- Udgiftsliste med pris/brug/nedgrader/sluk · Claude · uge 48; ejeren opsiger selv.
- Bestyrelsen tændes ved rigtige skyggetal + ejer-go.

## Tidsplan fra prioriteringstavlen 26/11 (ejer, #8719; roadmappet opdateret samme dag)
- **I dag tor 26/11 (byg i laner, ejer designer med):** planlægningssiden samlet #8419 + sæson-linser #8781 (live før skiftet) · prognose Model 2 + ryttere uden tal #8604 · ungdomskalender som mini-udgaver #7471 · S6-kalender regler + regelmatrix #5841 · afslutninger opad, færre flade, ikoniske ruter #8259 · kun denne dag #8592 · rækkeloft i formtop-optakt #8180 (+ audit af 1000-rækkeloftet) · AI-hold #8614 · motor #8189 #7645 #7644 #6912 · træning #8549 #7456 W1 #7947 #8776 · akademi #8060 #6944 · kontraktloft #7138 · mail 1+2 #8396 (ejer tjekker mailen senere i dag) · Platform v2 #8709 · design-løft #8737 (start; færdig 7-13/12) · prøveskifte #7325 · hjælp om form og hvile #8789. Live: løbsfilm-angreb #8045, "Sværere" #5850.
- **I morgen fre 27/11:** Pro 2.0 #8085 + moms/Stripe #4511 · patch notes-siden #8449 (med Claude) · aldring #8522 · bestyrelsen efter pause #8100 · (spejder-skøn og Android flyttet 26/11, se nedenfor).
- **Lør 28/11:** sæsonskiftet S5→S6 #7325 · advarsel før lås #7866 · taktik på telefon #8386 · "Angrib på" motor/gem/skærm #8828 (al taktik live før første S6-løb man 30/11, ejer 26/11) · årsag til jagt/forsvar i filmen #8824 (fre/lør).
- **Søn 29/11:** mellemtider i referatet #8343 (før sæsonstart, ejer 26/11) · kaptajn-advarsel #8458 · mail 2.
- **Man 30/11:** stabilitet #6917 · aftenkørsel #6490 · Postgres #6528.
- **Næste uge (2-6/12):** markedet samlet ét sted #8440 (design med ejer først) + spejder-skøn #7455 · tidsgrænse ved træthed #7715  · spejdet potentiale-sortering #7924.
- **Ugen efter (7-13/12):** **Onboarding-pakke:** #1140 #961 #1833 #7708 · **Motor runde 2:** #7715 #7565.
- **Uge 51 (14-20/12):** **Ungdom runde 2:** #7096.
- **December (S6):** potentiale 1-99 #8545 · evner forklaret #1833 · ungdom i bestyrelseslokalet #7096 · etapeløbsguide #7708 · hjælp i kontekst #961 · guidet første session #1140 · enkeltstart-positionering #7565.
- **2027 Q1:** nationale mesterskaber #934 · mentorer #1177 · træningslejr #5063 · U23- og junior-op/nedrykning #4620 #4621 · TTT #3463 · omdømme #4957 #5106 · værdi efter vist niveau #2798 · indstillingsside #3984.
- **Fortsat fra 25/11 (uændret):** triage-byg #8661 #8399 #7925 #8501 #8398 #8610 #8395 #7928 · regler #8718 · mistet træning #8606/#8421 (fre) · auto-tog #8711 · udgifter #8712 (fre) · instant feel #8714 · Discord #8715 · oprydning #8716 · versaler #8725 (i lane).
- **Nye issues 26/11 (ejerens kanal):** trænings-streak #8782 · achievements #8783 · notifikationer #8784 · spred etaperne #8785 · testhold ud af målinger #8786. Idé, ikke planlagt endnu.

## Næste uge: uge 49 (30/11-6/12)

- Annoncens første måling: tilmelding, første løb, 7-dages retention · Claude · efter launch.
- "Hvor hørte du om os?" #3796 · Codex · efter første kampagne · venter ejer.
- Autopris-incitament #8474 · farvepakke #8325 + #8326 + #8364 · lofter besluttes · assistent-design #8394 (byg dec.) · trækbar roadmap-tavle (admin, efter #8616) · Claude/Codex.
- E-mail, winback, notifikationer, PWA, SEO #8396 · Claude · plan først.
- Nyt byg efter til dørs: top 3 fra roadmap-afstemningen tages med i ugeplanen · ejer.
- #5918 · #1283.
- Fejlrettelse: sortér rytterlisten efter spejdet potentiale #7924 · "Stræk" bliver "Sværere" #5850 (ejer 23/11 aften).
- **man 30/11 ejer:** fair-play #3153 #3818 #4497 #7927 · #3092 #720 #691 #1450.
- Uge 49: #8696 (+#5327) #5385 #6889 #7041 #2236 #8698.
- Roadmap Uge 49 (ejer 24/11): mellemtider i referatet #8343 · tog-vagt #8665 (Codex).

## S6 (starter 28/11)

- Pro 2.0 #8085 (tre pakker med billeder, pris uændret, aldrig styrke) + betaling #4514 · billing #4512, #6062 · moms #4511 · udgivelseskrav.
- Profiltop #8281 · kolonner #8595 · indbakke #8280/#2223/#7467 · badges i én komponent #8587 · angreb #7884, #6912, #8061 · akademi #6944/#8036 (ejer 23/11).
- TTT #3463 · motor.
- U23 #4620 og junior #4621: senest i S6, inden S7 · løbstyper #7471.
- Holddynamik #1177 · onboarding #1140 · hjælp i kontekst #961 · evner forklaret #1833 · etapeløbsguide #7708.
- Taktik: enkeltstart-positionering #7565 · løbsfilm: angreb live #8045 (med #7861) · ungdom i bestyrelseslokalet #7096 (ejer 23/11 aften).
- Fornyelser og udløbne kort (design 9/11) · deling efter sæsonstart · inviter en ven efter Pro 2.0.

## Senere

- **Starten af 2027:** omdømme #4957/#5106. **Q1 2027:** #934, #5063.
- **S6+:** #6191, #5625, #1154, #5180.
- Indstillinger #3984 (dato-løfte #6947) · ny dato venter ejer.
- Fire nye spillerønsker (#8584 23/11): idé på roadmappet; byg efter til dørs.

## Parkeret

- Sikkerhed #7029 + #7034: ét vindue med ejeren; #7029 "ikke nu" (ejer 8/11).
- Idéer (ejer 10/11): #4630, #5621, #935, #1147.
- Interne værktøjer: afklares. Slid-varsel #8531: afvist 21/11. Meta Pixel/Conversions API: vent i første test (UTM først).
