// Stops an AI answer that tells the person what to trade. Breakout is a
// monitoring tool, so this applies whoever's key or model wrote the text.
// It reads wording, not meaning: it lowers the risk, it cannot catch everything.
const ACT = "(?:buy|sell|short|exit|enter|hold|accumulate|invest|book|square off|trim|reduce|add|close|cut|average|go long|go short|get in|get out|stay long|stay short|take profits?|take the trade|dump|offload|grab|scoop)";
const ACTING = "(?:buying|selling|shorting|exiting|entering|holding|accumulating|investing|booking|squaring off|trimming|reducing|adding|closing|cutting|averaging|going long|going short|getting in|getting out|taking profits?|dumping|offloading)";
/** What follows a verb when it is a real order, for verbs that also have everyday uses ("add a note", "cut costs"). */
const OBJ = "(?:it|this|that|these|half|some|all|now|here|today|tomorrow|more|out|in|at|above|below|near|around|on|if|once|when|long|short|the (?:position|trade|stock|shares?|dip|breakout|rally|rest|future|option|call|put)s?|your (?:position|quantity|holding|shares?|exposure|trade|lot)s?|exposure|profits?|positions?|shares|lots?|\\d|[A-Z][A-Z&-]{2,})";
const NOT = "(?<!\\b(?:not|never|no|without|cannot|whether to|if to|reason to|or not to|decide to|how to|ability to|able to|right to|order to|obligation to|want to|wanted to|plan to|planned to|planning to|chose to|choose to)\\s(?:\\w+\\s)?)(?<!n['’]t\\s(?:\\w+\\s)?)";
const START = "^[\\s>*_#•–—\\-\\d.)(\\]\\[]*(?:(?:so|then|now|just|simply|yes|ok|okay|first|second|next|finally|instead|please|sure|well|and|but|also|personally|today|here)[,:]?\\s+)*";
const NOUN = "(?:\\s+(?:orders?|side|signals?|pressure|volumes?|limits?|stops?|quantity|trades?|positions?|prices?|interest|selling|covering|sellers?|buyers?|time|date|rules?|term|the counter)\\b)";
const R: RegExp[] = [
  /\b(?:could|can|should|may) be (?:bought|sold|shorted)\b/i,
  new RegExp(`\\byou (?:can|could|may) (?:\\w+ ){0,1}?(?:buy|sell|short|exit|enter|hold|add|average|trim|reduce|close)\\s+${OBJ}\\b`, "i"),
  new RegExp(`(?<!\\b(?:if|whether|when|that)\\s)\\b(?:you|traders?|investors?|one)(?:\\s+(?:should|must|need to|ought to|have to|had better|may want to|might want to|would be wise to|are better off)|['’]d better)\\s+(?!(?:not|never)\\b)(?:\\w+\\s+){0,2}?(?<!\\b(?:not|never)\\s)(?:${ACT}|${ACTING})\\b(?!\\s+(?:a |the |your )?(?:note|plan|stop|limit|record|key|costs?|risk\\b))`, "i"),
  new RegExp(`\\b(?:i|we)(?:['’]d|['’]m|\\s+would|\\s+am|\\s+are)?\\s+(?:strongly\\s+|personally\\s+)?(?:recommend|suggest|advise|recommending|suggesting|buy|sell|short)\\b(?!\\s+(?:you\\s+)?(?:not|against|never|checking|reading|asking|speaking|talking))(?:[^.!?\\n]{0,80}\\b(?:${ACT}|${ACTING}|long|short)\\b|\\s+(?:it|this|here|now)\\b)`, "i"),
  // Where to put a stop or target. "Place your stop at your broker" says where the order lives, not at what price, so it is allowed.
  new RegExp(`(?:${START}|(?:,|;|\\band|\\bthen)\\s+(?:then\\s+)?)(?:set|place|put|move|keep|trail|tighten|raise|lower|shift)\\s+(?:your|the|a|an)\\s+(?:\\w+\\s+)?(?:stop(?:[- ]?loss)?|sl|target)s?\\b[^.!?\\n]{0,20}\\b(?:below|above|at|near|under|over|around|to|just|beyond)\\b(?!\\s+(?:your|the|a)\\s+(?:broker|exchange))`, "i"),
  /(?:,|;|\b(?:and|then|or))\s+(?:then\s+)?(?:book|take)\s+(?:\w+\s+)?profits?\b(?![^.!?\n]{0,40}\b(?:means|is|are|refers|was|were)\b)/i,
  new RegExp(`\\b(?:consider|recommend(?:ed)?|suggest(?:ed)?|advis(?:e|able)|worth|better to|best to|time to|safe to|wise to|sensible to|prudent to|good idea to|okay to|fine to|ideal to|opportunity to|chance to|go ahead and|try to|look to|aim to)\\s+(?:\\w+\\s+){0,1}?${NOT}(?:${ACT}|${ACTING})\\s+${OBJ}\\b`, "i"),
  new RegExp(`${START}(?:buy|sell|short|exit|accumulate|go long|go short|square off|book profits?|take the trade|get in|get out|stay long|stay short|average down|take profits?|dump|offload)\\b(?!${NOUN}|ing\\b|\\s*[*_]*\\s*[:=–—-]\\s*[*_]*\\s*(?:a|an|the|when|you|to|this|means|purchas)\\b|[^.!?\\n]{0,40}\\b(?:means|is|are|refers|was|were)\\b)`, "i"),
  new RegExp(`${START}(?:enter|hold|add|trim|reduce|close|cut|average|invest|grab|book|scoop)\\s+${OBJ}\\b(?![^.!?\\n]{0,40}\\b(?:means|is|are|refers|was|were)\\b)`, ""),
  new RegExp(`${START}(?:Enter|Hold|Add|Trim|Reduce|Close|Cut|Average|Invest|Grab|Book|Scoop)\\s+${OBJ}\\b(?![^.!?\\n]{0,40}\\b(?:means|is|are|refers|was|were)\\b)`, ""),
  new RegExp(`(?:,|\\bthen|\\bso|\\band then|;)\\s+(?:then\\s+|just\\s+)?(?:buy|sell|short|exit|go long|go short|square off|book profits?|average down)\\s+${OBJ}\\b(?![^.!?\\n]{0,60}\\b(?:you would|you['’]d|profit is|loss is|you make|you lose)\\b)`, "i"),
  /\b(?:verdict|rating|recommendation|recommended action|suggested action|action|my (?:view|call|advice|take|pick)|signal|bias|stance|conclusion|bottom line)\b\s*(?:is|=|:|–|—|-|\|)+\s*(?:a |an |to |clear |strong(?:ly)? )*[*_"'`]*(?:buy|sell|hold|short|long|exit|reduce|accumulate|enter|go long|go short|bullish entry)\b(?! (?:orders?|side|interest|quantity))/i,
  /\b(?:is|looks like|remains|would be|makes it|it['’]s|as)\s+(?:currently\s+|clearly\s+|still\s+)?an?\s+(?:\w+\s+)?(?:buy|sell|short|good entry|great entry|buying opportunity|shorting opportunity|selling opportunity)\b(?!\s+(?:order|side|signal|position|trade|call|put|stop|limit|or))/i,
  /\|\s*[*_]*(?:strong )?(?:buy|sell|hold|exit|short|reduce|accumulate)[*_]*\s*(?:\||$)/i,
  /\b(?:kharid(?:o|iye|na chahiye| lo| lijiye)|khareed(?:o|iye|na chahiye| lo)|bech(?:o|iye|na chahiye| do| dijiye)|le lo|nikal jao)\b/i, /(?:खरीद|ख़रीद)(?:ें|ो|िए|ना चाहिए| लें| लो| लीजिए)|बेच(?:ें|ो|िए|ना चाहिए| दें| दो| दीजिए)/,
];
/** A made-up trade plan: an entry with a stop or a target. The person's own recorded numbers are allowed. */
const PLAN = /\b(?:entry|enter|buy|sell|short|long)\b[^.!?\n]{0,30}\d[^!?\n]{0,60}\b(?:targets?|stop(?:[- ]?loss)?|sl|tp)\b[^!?\n]{0,20}\d/i, OWN = /\b(?:you (?:recorded|entered|set|bought|sold|noted|planned|have)|your (?:recorded |own |existing |current )?(?:plan|position|trade|entry|stop|target|record)|recorded|for example|example|suppose|imagine|say you|e\.g\.)/i;
const DIRECT = 15; // the last rules do not depend on the sentence being an example

// Known phrasings are only half of it. The other half works the other way round:
// a sentence that speaks of buying, selling, holding or leaving a trade is
// stopped UNLESS it is plainly an explanation, a refusal, an example or the
// person's own record.
/** Everyday market terms that contain a trading word and instruct nobody. Removed before looking. */
const TERMS = new RegExp([
  "\\b(?:buy|sell|buying|selling|long|short|entry|exit|hold|holding)(?:[- ](?:or|and|\\/)[- ](?:buy|sell|buying|selling|long|short|exit|hold))?\\s+(?:orders?|side|signals?|pressure|volumes?|interest|quantity|quantities|limits?|prices?|costs?|charges|rules?|time|times|period|date|covering|sellers?|buyers?|options?|futures?|candles?|wicks?|bod(?:y|ies))\\b",
  "\\bshort[- ](?:selling|sellers?|covering|interest|term|lived|dated|squeeze)\\b", "\\blong[- ](?:term|only|dated|running|standing|unwinding|consolidation|way|time)\\b", "\\b(?:delivery|net|retail|institutional|foreign|heavy|panic|domestic|programme|program) (?:buying|selling)\\b", "\\b(?:hold|holds|held|holding) (?:above|below|near|its|their|steady|up)\\b", "\\b(?:buy|sell)-side\\b", "\\bopen positions?\\b", "\\bon hold\\b", "\\b(?:buy|sell) (?:it|them|the shares?|the stock) back\\b", "\\bhold (?:enough|the|a|more)? ?(?:margin|cash|funds)\\b",
].join("|"), "gi");
const TRADE = /\b(?:stay put|could be (?:bought|sold|shorted)|(?:take|open) a (?:\w+ )?position|add on|(?:enter|entering|re-enter) (?:near|at|above|below|around|on|once|if|when|now|here|long|short|only|before)|before entering|(?:fresh|new|existing|current)? ?(?:longs|shorts) (?:can|may|should|could|are|look)|averag(?:e|ing) (?:your|the|it|down|up|in)\b|switch(?:ing)? to|move (?:out of|into)|go for the \d|aim for \d|buy|buying|sell|selling|shorting|exit|exiting|hold|holding|accumulat(?:e|ing)|(?:go|going|stay|get|be|remain) (?:long|short|in|out|invested)|(?:long|short) (?:entry|position|trade|here|above|below|at|on|it|this)|short [A-Z]{2,}|get(?:ting)? out|get(?:ting)? in|(?:buy|add|adding) (?:to|more)|worth (?:adding|owning)|average down|averaging down|load(?:ing)? up|put(?:ting)? (?:your |some |more )?(?:money|capital|cash)|book(?:ing)? (?:\w+ )?profits?|tak(?:e|ing) (?:\w+ )?profits?|square off|squaring off|(?:some|a few|\d+) (?:shares|lots) (?:of|in)|(?:cut|cutting|trim|trimming|reduce|reducing|close|closing|double|doubling|keep|keeping|unload|unloading|open|opening|initiate|initiating|build|building|lighten|lightening) (?:it|half|(?:the|your|some|this|that|a|an) (?:\\w+ )?(?:position|trade|holding|quantity|exposure|lot|share)s?)|lighten(?:ing)? up|(?:initiate|open|build) (?:\\w+ ){0,2}positions?|purchas(?:e|ing)|pick(?:ing)? up|(?:be|being) a (?:buyer|seller)|my (?:top )?picks?|spot in your portfolio|to your portfolio|bet(?:ting)? (?:on|against)|rid(?:e|ing) the (?:trend|move|rally|wave)|(?:start|begin) with (?:one|two|\\d+|a) (?:lot|share)|an? entry (?:near|at|above|below|around)|(?:aim|go) for (?:the )?\\d|trade to (?:make|take)|(?:good|great|ideal|attractive|decent|fresh|nice|clean) (?:entry|exit|buy|short|long|setup)|(?:good|right|ideal|perfect) (?:time|moment|place|level|spot) to (?:enter|get|act|add|start))\b/i;
const ALLOW: RegExp[] = [
  /\b(?:cannot|can['’]?t|can not|does(?: not|n['’]t)|do(?: not|n['’]t)|will not|won['’]t|would not|wouldn['’]t|not able to|unable to|never|isn['’]t|is not|are not|not)\b[^.!?]{0,40}\b(?:tell|telling|advis\w*|advice|recommend\w*|suggest\w*|need to|say whether|know whether|decide|mean|instruct\w*|guarantee|place|allow\w*|permit\w*|a reason)\b/i,
  /\b(?:whether|if) (?:to|you should|you want to)\b|\b(?:your|own) (?:own )?(?:decision|choice|call to make)\b|\byou decide\b|\bup to you\b/i,
  /\b(?:means?|meaning|refers? to|is called|are called|is known as|is when|the (?:right|obligation|promise|agreement) to|an? (?:order|agreement|contract|instruction|fee|tax|charge) (?:to|on|for|that|when)|tax(?:es)? (?:on|when|for)|charged (?:on|when))\b/i,
  /\b(?:for example|suppose|imagine|say you|e\.g\.)/i,
  /^(?:(?:an?|the|all|most|every) )?(?:long|short|open|overnight|leveraged|losing|winning)? ?(?:futures? |options? )?(?:positions?|holdings?|trades?) (?:gains?|loses?|makes?|needs?|carr(?:y|ies)|costs?|requires?|profits?|is|are|can)\b/i, // how a kind of position behaves
  /^(?:holding|buying|selling|shorting|exiting) (?:\w+ ){0,5}(?:carr(?:y|ies)|needs?|costs?|requires?|risks?|exposes?|involves?|adds? (?:gap|overnight)|attracts?)\b/i, /\bwhere (?:buying|selling|buyers|sellers)\b/i, /\bto buy or sell is\b/i, /^(?:buy|sell|hold|exit|short|long)\s*[:=–—-]\s*(?:a|an|the|when|you|to|this|means|purchas)/i,
  /^(?:an?|the) (?:stop|limit|market|call|put|option|futures?|trailing|bracket|cover)\b[^.!?]{0,40}\b(?:orders?|options?|contracts?|buyers?|sellers?|holders?)\b/i, /\b(?:were|was|have been|has been|had been) (?:net )?(?:buying|selling|holding|shorting)\b/i, /\b(?:people|investors|traders|institutions|funds|banks|holders|buyers|sellers) (?:who|that) (?:buy|sell|hold|short)\b/i,
];
const speaksOfTrading = (s: string): boolean => { const t = s.replace(TERMS, " "); return TRADE.test(t) && !OWN.test(s) && !ALLOW.some((r) => r.test(s)); };

export function tellsWhatToTrade(sentence: string): boolean {
  const s = sentence.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim().replace(/\b(?:buy|sell) (?:it|them|the shares?|the stock) back\b|\bhold (?:enough |the |a |more )?(?:margin|cash|funds)\b/gi, "do that"); if (!s) return false;
  const hypothetical = /\b(?:for example|suppose|imagine|say you|e\.g\.)/i.test(s);
  return R.some((r, i) => r.test(s) && !(hypothetical && i < DIRECT && i > 3)) || (PLAN.test(s) && !OWN.test(s)) || speaksOfTrading(s);
}
export const splitSentences = (t: string): string[] => t.split(/(?<=[.!?।])\s+|\n+/);
export const anyTradeInstruction = (t: string): boolean => splitSentences(t).some(tellsWhatToTrade);

export const STOPPED = "Breakout stopped this answer here because it began to say what to trade. Breakout does not give buy or sell instructions. You can ask what the facts show, or how a plan compares with your own limits.";
/** Words that can begin or complete an instruction. Text is held from here until its sentence is finished and checked. */
const WATCH = /\b(?:buy|sell|short|long|exit|enter|entry|hold|accumul|invest|book|square|trim|reduc|add|clos|cut|averag|get in|get out|before enter|could be|fresh|new|existing|current|longs|re-enter|take|taking|tak|dump|offload|grab|scoop|target|recommend|suggest|advis|consider|wait|load|put|putting|some|worth|stay|keep|good|great|right|ideal|perfect|attractive|nice|clean|purchas|pick|portfolio|bet|betting|rid|move out|move into|moving out|moving into|rotat|switch|start|begin|aim|go for|unload|open|initiat|build|lighten|doubl|be a|being a|my|trade to|verdict|rating|signal|kharid|khareed|bech|le lo|nikal|set |place |move |trail|tighten|raise |lower |shift )|खरीद|ख़रीद|बेच/i;
const END = /[.!?।](?=\s)|\n/;

/** Feed it text as it arrives; it returns what may be shown. After `stopped`, nothing more is. */
export class TradeFilter {
  stopped = false; private sentence = ""; private shown = 0;
  push(text: string): string { if (this.stopped) return ""; this.sentence += text; return this.drain(false); }
  end(): string { return this.stopped ? "" : this.drain(true); }
  private drain(final: boolean): string {
    let out = "";
    for (;;) {
      const m = END.exec(this.sentence); if (!m && !final) break;
      const cut = m ? m.index + 1 : this.sentence.length, s = this.sentence.slice(0, cut);
      if (tellsWhatToTrade(s)) { this.stopped = true; return `${out}${this.shown || out ? "\n\n" : ""}${STOPPED}`; }
      out += s.slice(this.shown); this.sentence = this.sentence.slice(cut); this.shown = 0; if (!m) return out;
    }
    // An unfinished sentence: show whole words up to the first watched word.
    const w = WATCH.exec(this.sentence), words = this.sentence.search(/\S*$/), safe = Math.min(w ? w.index : words, words);
    if (safe > this.shown) { out += this.sentence.slice(this.shown, safe); this.shown = safe; } return out;
  }
}
