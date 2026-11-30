# What the research says, and what QuickRead does about it

Compiled 2026-11-30. These are mostly short-text lab studies; nobody has tested this exact
design (thumb-hold, warm-up ramp, release-to-page). Items marked *(cited)* were seen only
through papers that cite them.

## Will retention get worse?

| Speed | Evidence | Verdict |
|---|---|---|
| ≤ 350 wpm | No significant comprehension difference vs normal reading at 250/300/350 wpm (Di Nocera, Ricciardi & Juola 2018, n=209) | Fine. Already ~1.4× the average adult (238–260 wpm, Brysbaert 2019) |
| 400–450 wpm | Comprehension significantly lower than normal reading (Di Nocera 2018) | Real but moderate loss |
| 600+ wpm | Memory for meaning better at 300 than 600 (Chen 1986); review concludes 2–3× speed without loss is unlikely (Rayner et al. 2016) | Skimming, not reading |

Other findings:
- Spritz-style RSVP lowered literal comprehension and **reduced blinking** (more eye fatigue), even at 250 wpm (Benedetto et al. 2015).
- Over long texts, RSVP raised mental workload (Öquist & Goldstein 2003).
- **Blocking re-reading hurts comprehension**, and RSVP apps do exactly that (Schotter, Tran & Rayner 2014). Re-reading normally happens on 10–15% of eye movements.
- The **red ORP letter** rests on a real effect: words are recognized fastest when the eye lands between the start and middle (O'Regan & Jacobs 1992). But no independent study shows the Spritz alignment improves comprehension. Keep it, don't oversell it.

## What QuickRead does with that

| Feature | Why |
|---|---|
| Default 350 wpm; speed labelled *comfortable* ≤360, *some comprehension loss* to 500, *skimming* above | Dose–response data above |
| Release to see the page, tap any word, back-a-sentence button, swipe left while holding | Restores the re-reading RSVP removes (Schotter 2014) |
| Pauses at commas/sentences/paragraphs, with minimums of 320 ms (sentence) and 450 ms (paragraph) | Pauses remove the RSVP comprehension drop (Masson 1983 *(cited)*); ~1 s between sentences matched normal recall (Potter 1984 *(cited)*). The minimums are our extrapolation |
| Longer slots for long words and mid-sentence names, shorter for very common words | Readers dwell longer on long and rare words (Rayner 1998); adaptive timing cut workload (Öquist & Goldstein 2003) |
| **Recall check** at chapter ends: one line from memory | Free recall beats re-studying at 2 days and 1 week (Roediger & Karpicke 2006); practice testing is "high utility" (Dunlosky et al. 2013) |
| **Refresher** of your own recall line when you come back after ~a day | Spaced retrieval: best gap ≈ 20–40% of how long you want to remember (Cepeda et al. 2008) |
| Rest reminder after 10 min of RSVP | Reduced blinking and fatigue (Benedetto 2015). The 10 min interval is a guess |
| Context line (faint surrounding words), on by default | **Untested**: may restore some look-ahead, may pull the eyes off the focus point. Worth an A/B test |

## Pictures and sketches

- Pictures that explain the text help, **on a still page** (Carney & Levin 2002; dual coding, Clark & Paivio 1991).
- Interesting but irrelevant extras hurt learning: 58 studies (Sundararajan & Adesope 2020); this is Mayer's coherence principle.
- Things that suddenly appear grab attention (Yantis & Jonides 1990). Children in a decorated classroom scored 42% vs 55% in a plain one (Fisher et al. 2014).
- Training readers to picture scenes themselves improves comprehension (de Koning et al. 2016; mostly children).

**Conclusion:** don't flash images while words are flashing. If we add sketches, put them on the
paused page (margin doodles beside the paragraph that mentions the thing) or at chapter breaks,
and test with the recall check.

**Best sketch source:** Google *Quick, Draw!*
- License: CC BY 4.0, commercial use OK with credit.
- 345 hand-drawn categories.
- The full set is 24 GB and the bucket blocks browser fetches, so prepare it ahead: a build script downloads part of each category file, keeps 3–5 clean drawings, and turns them into SVG paths. The result is roughly 1–3 MB shipped with the app.
- Map text to sketches with Brysbaert concreteness ratings plus a WordNet synonym table (puppy → dog).
- Gaps: Phosphor or Tabler line icons (MIT).
- Avoid OpenMoji (share-alike) and Noun Project (mixed styles, paid).

## Audiobook sync

- Reading while listening helps a little overall (g = 0.18), and only when the **audio sets the pace** (g = 0.41 vs 0.06 when self-paced) (Clinton-Lisell 2023).
- Speech stays understandable up to about 2× (Brungart et al. 2007). So audio mode tops out at about 300–350 wpm, which happens to be the comfortable zone.

## Open questions nobody has studied

- Whether a thumb-hold control helps or hurts.
- Whether the warm-up ramp helps.
- How much of the RSVP loss the release-to-page view wins back.
- Retention over a whole book. Almost all studies test immediately, on short passages.

The recall check gives each reader their own data on this.

## References

- Rayner et al. 2016, PSPI: https://www.psychologicalscience.org/publications/speed_reading.html
- Schotter, Tran & Rayner 2014: https://journals.sagepub.com/doi/abs/10.1177/0956797614531148
- Di Nocera et al. 2018: https://www.inderscience.com/filter.php?aid=96118
- Brysbaert 2019: https://www.gwern.net/doc/psychology/linguistics/2019-brysbaert.pdf
- Chen 1986: https://link.springer.com/article/10.3758/BF03197693
- Benedetto et al. 2015, Computers in Human Behavior 45:352–358
- Öquist & Goldstein 2003: https://unpaywall.org/10.1007%2F3-540-45756-9_18
- Rayner 1998: https://pubmed.ncbi.nlm.nih.gov/9849112/
- O'Regan & Jacobs 1992: https://dx.doi.org/10.3758/BF03209148
- Roediger & Karpicke 2006: https://pubmed.ncbi.nlm.nih.gov/16507066/
- Dunlosky et al. 2013: https://www.psychologicalscience.org/news/releases/which-study-strategies-make-the-grade.html
- Cepeda et al. 2008: https://pubmed.ncbi.nlm.nih.gov/19076480/
- Carney & Levin 2002: https://www.doi.org/10.1023/A:1013176309260
- Sundararajan & Adesope 2020: https://news.wsu.edu/2020/03/19/seductive-details-inhibit-learning/
- Fisher, Godwin & Seltman 2014: https://pubmed.ncbi.nlm.nih.gov/24855019/
- Yantis & Jonides 1990: https://pubmed.ncbi.nlm.nih.gov/2137514/
- de Koning et al. 2016: https://link.springer.com/article/10.1007/s10648-016-9380-4
- Clinton-Lisell 2023: https://commons.und.edu/ehb-fac/75
- Brungart et al. 2007: https://www.isca-archive.org/interspeech_2007/brungart07_interspeech.pdf
- Quick, Draw! dataset: https://github.com/googlecreativelab/quickdraw-dataset
- Concreteness ratings (Brysbaert et al. 2014): https://raw.githubusercontent.com/ArtsEngine/concreteness/master/Concreteness_ratings_Brysbaert_et_al_BRM.txt
