// Stage 0b — the work-authorisation gate, run after the tech gate and ahead of the cascade.
//
// TEJA'S RULINGS, 2026-10-24. 18:44 IST: "drop everything which need this us auth and set this
// option in system". 19:13 IST, refining it: "i am ok with us jobs where i can work remotly, the
// jobs which needs visa and all, like i need to do on side or hybrid with us based in us office
// is not ok", and allowed = "indian + remote + india visa free countrys". The list lives in
// search_preferences.work_authorized_countries (migration 20261024190000), for the same reason
// the tech gate's config lives there: no new filter_rule_type enum value, no cascade.ts change.
// "Visa-free" means visa-free WORK: for an Indian citizen, Nepal and Bhutan (treaty).
//
// TEJA'S RULINGS, 2026-11-04, REVERSING THE 10-24 REMOTE HALF. 18:26 IST: "i dont need country
// lokced remote except indain remote jobs", then "i want remote jobs with no country lock too".
// He had read "remote" as "work from India for a US company"; "Remote - US" means "must live and
// be authorised in the US", which no visa reaches. So a remote part that NAMES places outside the
// list now counts as elsewhere, under search_preferences.remote_location_policy
// 'unlocked_or_authorized' (migration 20261104193000, the default). 'any' keeps the 10-24
// behaviour and is one Settings choice away. Unclear locations ("In-Office", "2 Locations") are
// KEPT (same day) unless the JD's own "Location:" line names only places outside the list.
//
// THE RULE, in one line:
//   DROP iff a list is set AND (every location part names a place outside the list and, under
//   'any', none says remote; OR the board location names no place and the JD's location line
//   names only places outside the list; OR no part is in the list AND the JD states a
//   US-specific legal requirement while the US is not on the list).
//
// WHY LOCATION FIRST. Measured on the 2535 live passed_filters rows (2026-10-24): the location
// string is where boards say where the work happens. US-specific requirement text appeared on
// only ~115 rows, and the country-neutral sponsorship wording ("unable to sponsor") meant the
// UK, Poland or an export licence there, so it is not used at all.
//
// WHY jobs.work_arrangement IS NOT READ. Measured the same day: 466 rows carry 'remote' while
// their location names a city, and the JDs disagree (Ramp 32/32 "in-office", Notion 24/25
// "in person", Replit 15/15 "hybrid"). Remote is read from the location text only.
//
// FAIL-OPEN ON MISSING DATA (CLAUDE.md section 6). An unset list, a location part naming no
// country the gate knows, a missing location and a remote part that names no place all KEEP the
// job (under 'any', every remote part). Only a positive signal drops. A missing answer must never
// become a rejection.

// The HTML stripper the ATS adapters use, so the JD's location line is read from plain text with
// its paragraph breaks kept (they are what end the line).
import { stripHtml } from "../ats/types.ts";

// What a remote location part means (search_preferences.remote_location_policy, 2026-11-04).
// A CLOSED UNION, never a boolean: the column holds exactly these two literals (CHECK constraint),
// and a third reading must not compile.
export type RemoteLocationPolicy =
  // Teja's 11-04 default: remote is kept when it names no place or a place on the list.
  | "unlocked_or_authorized"
  // The 10-24 behaviour: any part that says remote is kept, wherever it is locked to.
  | "any";

// The two literals, for the one mapper that reads the column (context.ts) to check shape against.
export const REMOTE_LOCATION_POLICIES: readonly RemoteLocationPolicy[] = ["unlocked_or_authorized", "any"];

// The verdict: the same three-outcome shape as the tech gate's, so one reading covers both.
export type WorkAuthVerdict =
  // No objection.
  | { readonly drop: false }
  // No objection, but the config is unset or partly unreadable, which should be visible.
  | { readonly drop: false; readonly warning: string }
  // Rejected. `code` lands in applications.drop_reason; `reason` is the prose for the run log.
  | { readonly drop: true; readonly code: WorkAuthDropCode; readonly reason: string };

// The single drop_reason this gate writes. A closed literal so no caller invents a spelling.
export type WorkAuthDropCode = "work_auth";

// The three job texts the gate reads. Narrow on purpose: nothing else about a job matters here.
export interface WorkAuthJob {
  // Only quoted in the reason prose.
  readonly title: string;
  // The board's location string; the main signal.
  readonly locationRaw: string | null;
  // The JD text; read only for the US-specific requirement phrases.
  readonly description: string | null;
  // Structured location facts the board sent beside the free text. REQUIRED (pass NO_BOARD_HINTS when there are none)
  // so a caller cannot forget it and silently switch the Ashby locks off (CLAUDE.md section 6, 2026-11-20).
  readonly board: BoardLocationHints;
}

/* BOARD LOCATION HINTS (pending R, 2026-11-20; orch ruling B at 23:55 IST). Ramp 644d66ae is "remote US only" but its
   Ashby `location` is a bare "Remote"; the only US signal is raw_payload.address.postalAddress.addressCountry. Quora's
   places live only in raw_payload.secondaryLocations. Measured live on 2026-11-20: 709 of 9985 Ashby rows carry
   secondaryLocations; 39 bare-"Remote" rows (5 companies) carry addressCountry "United States", none saying
   "anywhere"; 119 carry no country and keep. Ashby only: no other adapter's payload is read. */
export interface BoardLocationHints {
  // Extra places the posting is open in (Ashby secondaryLocations), each "<location>, <country>"; judged as location
  // parts. An unreadable entry becomes a placeless part, which keeps the job rather than letting the readable ones decide.
  readonly secondaryLocations: readonly string[];
  // Ashby's addressCountry, kept ONLY for a workplaceType "Remote" posting with no secondary location; null otherwise.
  // The gate applies it only when the free-text location is a bare "Remote" (see screenWorkAuth).
  readonly remoteHqCountry: string | null;
}

// "No hints": every non-Ashby job, and every Ashby payload that carries none.
export const NO_BOARD_HINTS: BoardLocationHints = Object.freeze({ secondaryLocations: Object.freeze([]) as readonly string[], remoteHqCountry: null });

// The three Ashby payload fields the hints read, as UNKNOWN: callers hand over either the whole stored raw_payload
// (via ashbyLocationFields) or three JSON paths a PostgREST select picked out, and both are untrusted shapes.
export interface AshbyLocationFields {
  // raw_payload.secondaryLocations.
  readonly secondaryLocations: unknown;
  // raw_payload.workplaceType.
  readonly workplaceType: unknown;
  // raw_payload.address.postalAddress.addressCountry.
  readonly addressCountry: unknown;
}

// A plain object, or null: arrays and primitives are not a payload with fields.
const objectOrNull = (value: unknown): Record<string, unknown> | null =>
  // typeof null is "object", so it is excluded explicitly; an array is an object too.
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

// A non-blank trimmed string, or null: a blank country is no country.
const nonBlank = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

// The three fields out of a stored Ashby raw_payload. Anything missing or mis-shaped reads as undefined.
export function ashbyLocationFields(payload: unknown): AshbyLocationFields {
  // The payload itself.
  const root = objectOrNull(payload);
  // The nested postal address, when there is one.
  const postal = objectOrNull(objectOrNull(root?.address)?.postalAddress);
  // Unknown values handed on; boardLocationHints validates them.
  return { secondaryLocations: root?.secondaryLocations, workplaceType: root?.workplaceType, addressCountry: postal?.addressCountry };
}

// The hints for one job. `provider` is jobs.ats_provider; only "ashby" yields any.
export function boardLocationHints(provider: unknown, fields: AshbyLocationFields): BoardLocationHints {
  // Another board's payload is never read as Ashby's.
  if (provider !== "ashby") return NO_BOARD_HINTS;
  // Each secondary entry as one location part; absent or non-array means none.
  const secondaryLocations = Array.isArray(fields.secondaryLocations)
    ? fields.secondaryLocations.map((entry) => {
      // The entry object, if it is one.
      const item = objectOrNull(entry);
      // Its free text and its structured country.
      const [text, country] = [nonBlank(item?.location), nonBlank(objectOrNull(objectOrNull(item?.address)?.postalAddress)?.addressCountry)];
      // Both, joined with a comma so the gate keeps them one part; either alone; or a placeless marker that keeps.
      return [text, country].filter((part) => part !== null).join(", ") || "(unreadable secondary location)";
    })
    : [];
  // The HQ country counts only for a fully remote posting that lists no secondary place (secondary takes precedence).
  const remoteHqCountry = secondaryLocations.length === 0 && fields.workplaceType === "Remote" ? nonBlank(fields.addressCountry) : null;
  // Nothing found: the shared empty value, so callers and tests compare equal.
  return secondaryLocations.length === 0 && remoteHqCountry === null ? NO_BOARD_HINTS : { secondaryLocations, remoteHqCountry };
}

// The `jobs` columns a PostgREST embed adds to carry the hints: three JSON paths, never the whole raw_payload (an Ashby
// payload holds the full HTML JD, so selecting it per queue row would multiply the read for three small fields).
// One constant so the matcher and the auditor select the same aliases boardHintsFromSelect reads.
export const BOARD_HINT_SELECT = "ats_provider, ashby_secondary:raw_payload->secondaryLocations, ashby_workplace:raw_payload->workplaceType, ashby_country:raw_payload->address->postalAddress->addressCountry";

// The selected aliases, as a row carries them. Unknown: they are JSON from the payload, validated by boardLocationHints.
export interface BoardHintColumns {
  // jobs.ats_provider.
  readonly ats_provider?: unknown;
  // raw_payload->secondaryLocations.
  readonly ashby_secondary?: unknown;
  // raw_payload->workplaceType.
  readonly ashby_workplace?: unknown;
  // raw_payload->address->postalAddress->addressCountry.
  readonly ashby_country?: unknown;
}

// The hints from a row selected with BOARD_HINT_SELECT.
export const boardHintsFromSelect = (row: BoardHintColumns): BoardLocationHints =>
  // Same validation as the full-payload path.
  boardLocationHints(row.ats_provider, { secondaryLocations: row.ashby_secondary, workplaceType: row.ashby_workplace, addressCountry: row.ashby_country });

// A board location that is exactly "Remote" and nothing else: the only string the Ashby HQ lock reads past.
const BARE_REMOTE = /^\s*remote\s*$/i;

// Separators between DIFFERENT locations in one string ("Seattle, WA; Austin, TX",
// "United States | Canada", "SF or Remote"). Commas are NOT here: they separate city, state and
// country inside ONE location. "/" is not here either: "3 days/week" would split a sentence and
// leave an unknown fragment that keeps the job.
const PART_SEPARATOR = /[;|\n]|\s&\s|\s+(?:and|or)\s+/i;

// Words saying the work can be done from anywhere (or anywhere in a region). "Hybrid" is not one.
// "Home based" added 2026-11-04: Canonical-style boards write "Home based - EMEA" for remote.
const REMOTE = /\b(?:remote|work from home|wfh|anywhere|worldwide|home[- ]?based)\b/i;

// Words joined into one case-insensitive alternation, whole-word on both ends.
const words = (list: readonly string[]): RegExp => new RegExp(`\\b(?:${list.join("|")})(?![a-z])`, "i");

// Arabic-script aliases, matched as a plain alternation. `\b` cannot be used: in a JS regex without the
// `u` flag it is ASCII-only, so it never fires between Arabic letters (2026-11-06: the first live Arabic
// location, Dubai). A trailing "not another Arabic letter" check stands in for the word end, so "مصر"
// (Egypt) does not match inside "مصرف" (bank). No leading check: Arabic glues prefixes onto words
// ("بالكويت" = in Kuwait), and a leading check would miss exactly those. Bare "عمان" is left out on purpose:
// it spells both Oman and Amman, and an unresolved part keeps the job, which is the safe direction.
// The `u` flag makes \p{L} available: ANY letter after the alias (alef wasla U+0671, Persian yeh and keheh, Latin)
// means the alias is only the front of a longer word, which the narrower range [ء-ي] missed (review, 2026-11-07).
const arabic = (list: readonly string[]): RegExp => new RegExp(`(?:${list.join("|")})(?!\\p{L})`, "u");

// Every country the 469 distinct live location strings name (2026-10-24), by its own name, its
// common abbreviations and the cities and regions boards write instead of it. Canonical name
// first: it is what work_authorized_countries entries resolve to and what the reason quotes.
// Ambiguous names are left out on purpose ("Cambridge", "Georgia"): an unresolved part keeps
// the job, which is the safe direction.
const COUNTRIES: readonly { readonly name: string; readonly patterns: readonly RegExp[] }[] = [
  // Teja's own country, its cities and states.
  // 2026-11-05: every state/UT name and the major cities, so an Indian state code that is also a
  // US/UK one ("Raipur, CT", "Leh, LA", "Dehradun, UK") resolves to India too, and a part naming
  // India is authorised. Left out on purpose: "punjab" and "kashmir" (Pakistan has them too) and
  // "salem" (also US towns): an unresolved part keeps the job anyway.
  { name: "India", patterns: [words([
    "india", "ind", "bengaluru", "bangalore", "hyderabad", "pune", "mumbai", "delhi", "ncr", "gurugram", "gurgaon", "noida", "chennai", "kolkata", "lucknow", "gift city", "karnataka", "maharashtra", "haryana", "telangana",
    // States and union territories by name.
    "andhra pradesh", "arunachal pradesh", "assam", "bihar", "chhattisgarh", "goa", "gujarat", "himachal pradesh", "jharkhand", "kerala",
    "madhya pradesh", "manipur", "meghalaya", "mizoram", "nagaland", "odisha", "orissa", "rajasthan", "sikkim", "tamil nadu", "tripura",
    "uttar pradesh", "uttarakhand", "west bengal", "ladakh", "jammu", "chandigarh", "puducherry", "pondicherry", "lakshadweep", "andaman",
    // Cities: state capitals and the tech and metro hubs boards write.
    "raipur", "bhilai", "leh", "kargil", "dehradun", "haridwar", "srinagar", "shimla", "gandhinagar", "ahmedabad", "vadodara", "surat",
    "jaipur", "jodhpur", "udaipur", "bhopal", "indore", "patna", "ranchi", "bhubaneswar", "guwahati", "kochi", "cochin", "thiruvananthapuram",
    "trivandrum", "coimbatore", "madurai", "mysuru", "mysore", "mangaluru", "mangalore", "visakhapatnam", "vizag", "vijayawada", "warangal",
    "nagpur", "nashik", "thane", "navi mumbai", "panaji", "mohali", "ludhiana", "amritsar", "kanpur", "varanasi", "agra", "faridabad",
    // 2026-12-04 L5: Indian spellings and neighbourhoods live rows wrote alone (the "bengalru" typo, Mumbai's Powai/Bandra/
    // Andheri/Malad, Bengaluru's Whitefield/Manyata, Hyderabad's Gachibowli), so the new US/foreign aliases cannot
    // leave such a part resolving abroad only.
    "bhubaneshwar", "bengalru", "powai", "bandra", "andheri", "malad", "whitefield", "gachibowli", "manyata",
  ])] },
  // Visa-free work for Indians by treaty.
  { name: "Nepal", patterns: [words(["nepal", "kathmandu", "lalitpur", "pokhara"])] },
  // Visa-free work for Indians by treaty.
  { name: "Bhutan", patterns: [words(["bhutan", "thimphu"])] },
  // The US: name, states, tech cities, and case-sensitive codes ("US", "SF", ", TX").
  {
    name: "United States",
    patterns: [
      // Names, states (Georgia omitted: also a country) and cities, case-insensitive.
      words([
        "united states", "usa", "u\\.s\\.a\\.?", "u\\.s\\.",
        "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "hawaii",
        "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts",
        "michigan", "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey",
        "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania",
        "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington",
        "west virginia", "wisconsin", "wyoming",
        "san francisco", "nyc", "seattle", "austin", "boston", "chicago", "los angeles", "san jose", "palo alto",
        "mountain view", "sunnyvale", "san mateo", "redwood city", "menlo park", "santa clara", "san diego", "denver",
        "atlanta", "miami", "bay area", "silicon valley", "brooklyn", "cupertino", "oakland", "berkeley", "pittsburgh",
        "philadelphia", "dallas", "houston", "portland", "salt lake city", "raleigh", "boulder", "ann arbor", "detroit",
        "minneapolis", "phoenix", "nashville", "baltimore", "arlington", "reston", "irvine", "santa monica", "bellevue",
        "redmond", "kirkland", "emeryville", "foster city", "burlingame", "stamford", "sacramento", "honolulu",
        // 2026-11-04 gaps: lower-case "sf" (7 live rows; "sf" is no English word, so case-insensitive
        // is safe) and Alpharetta, which resolves "Alpharetta, Georgia" without naming the
        // ambiguous state.
        "sf", "alpharetta",
        // 2026-11-11: "Any State" is the US "any of the 50 states" phrasing (RainFocus a4a74262). A part that also names
        // India still resolves to India too, so "any state in India" stays authorised.
        "any state",
        // 2026-12-04 L5: US cities and phrasings that passed as unknown on 30 days of live rows. Ambiguous names stay out
        // (Reading, Richmond, Durham, Cambridge, Springfield, Parkville, Bowie, Salt Lake): a UK/AU twin would drop wrongly.
        "tampa", "memphis", "charlotte", "orlando", "evanston", "pleasanton", "rockville", "tysons", "cincinnati", "canonsburg",
        // More live US cities; "st\. paul" escapes the dot so it never matches "st paul" by accident of the wildcard.
        "wenatchee", "old greenwich", "west palm beach", "st\\. paul", "saint paul", "southaven", "marietta", "sandston",
        // Run-together and coast phrasings boards write for the US ("USCA", "NewYork", "SanJose", "East Coast").
        "east coast", "west coast", "usca", "district of columbia", "newyork", "sanjose", "toledo", "knoxville", "greensboro", "allentown",
      ]),
      // Codes only safe case-sensitively: "US" (not "us"), "SF", "NY", and ", XX" state codes.
      // AR, GA, IN, MN, OR, TN and UT are left out: they are also Indian codes (Arunachal, Goa,
      // India itself, Manipur, Odisha, Tamil Nadu, Uttarakhand), so "Coimbatore, TN" or
      // "Jaipur, IN" would resolve to the US and drop. Without them such a part is unknown and
      // kept; a US city in those states is kept too unless its name is in the list above.
      // 2026-12-04 L5: a dash also introduces the code ("Remote - CA", "Austin - TX"), the second most common live form after
      // the comma. Same code list, so "Remote - GA" / "Chennai - TN" stay unknown and kept.
      /\bUS\b|\bSF\b|\bNY\b|(?:,|\s-)\s*(?:AL|AK|AZ|CA|CO|CT|DE|FL|HI|ID|IL|IA|KS|KY|LA|ME|MD|MA|MI|MS|MO|MT|NE|NV|NH|NJ|NM|NC|ND|OH|OK|PA|RI|SC|SD|TX|VT|VA|WA|WV|WI|WY|DC)\b/,
    ],
  },
  // Canada; "CAN" and ", BC" only in capitals.
  { name: "Canada", patterns: [words(["canada", "toronto", "vancouver", "montreal", "montréal", "ottawa", "ontario", "quebec", "alberta", "british columbia", "manitoba", "nova scotia", "b\\.c\\.",
    // 2026-11-11: Acceldata 8feb1dd5 "Kitchener" passed as unknown; the Waterloo-region and other tech cities.
    "kitchener", "waterloo", "calgary", "edmonton", "winnipeg", "halifax", "mississauga", "markham", "burnaby", "saskatoon", "regina", "québec",
    // 2026-12-04 L5: provinces and a capital live rows named alone.
    "prince edward island", "charlottetown", "new brunswick", "newfoundland"]), /\bCAN\b|,\s*BC\b/] },
  // The UK, its nations and cities.
  // United Kingdom: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "United Kingdom", patterns: [words(["uk", "united kingdom", "england", "scotland", "wales", "northern ireland", "london", "bristol", "belfast", "manchester", "edinburgh", "glasgow", "leeds", "cardiff", "sheffield", "nottingham", "liverpool", "newcastle",
    // 2026-12-04 L5: UK towns and a county that passed as unknown ("Reading" stays out: also Reading, PA).
    "great britain", "oxfordshire", "henley-on-thames", "basildon", "chelmsford", "peterborough", "hitchin", "bury st edmunds"]), /\bGB\b/] },
  // Ireland ("Northern Ireland" is the UK).
  { name: "Ireland", patterns: [/(?<!northern )\bireland\b|\bdublin\b|\bgalway\b|\blimerick\b/i] },
  // Continental Europe, one row each, from the live strings.
  // France: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "France", patterns: [words(["france", "paris", "lyon", "toulouse", "marseille", "bordeaux", "lille", "nantes", "grenoble",
    // 2026-12-04 L5: Rennes passed as unknown.
    "rennes", "sophia antipolis", "île-de-france", "ile-de-france"])] },
  { name: "Germany", patterns: [words(["germany", "ger", "berlin", "munich",
    // 2026-12-04 L5: Bad Homburg and Duisburg passed as unknown.
    "bad homburg", "duisburg",
    // 2026-11-11: Invesco 2de04f18 "Frankfurt, Hesse" passed as unknown; the other big cities and the states boards write.
    "münchen", "frankfurt", "hamburg", "cologne", "köln", "stuttgart", "düsseldorf", "dusseldorf", "leipzig", "dresden", "karlsruhe", "nuremberg", "nürnberg", "heidelberg", "hanover", "hannover", "bonn", "mannheim", "darmstadt",
    "hesse", "hessen", "bavaria", "bayern", "baden-württemberg", "baden-wurttemberg", "north rhine-westphalia", "nordrhein-westfalen", "saxony", "sachsen", "deutschland"])] },
  // Netherlands: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Netherlands", patterns: [words(["netherlands", "amsterdam", "rotterdam", "utrecht", "eindhoven", "the hague", "den haag", "delft", "groningen", "holland",
    // 2026-12-04 L5: Breda and Capelle (aan den IJssel) passed as unknown.
    "breda", "capelle"])] },
  { name: "Spain", patterns: [words(["spain", "valencia", "seville", "sevilla", "malaga", "málaga", "bilbao", "zaragoza", "madrid", "barcelona"])] },
  { name: "Portugal", patterns: [words(["portugal", "porto", "braga", "coimbra", "lisbon"])] },
  { name: "Poland", patterns: [words(["poland", "wroclaw", "wrocław", "poznan", "poznań", "lodz", "łódź", "katowice", "kraków", "warsaw", "gdańsk", "gdansk", "krakow"])] },
  // Italy: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Italy", patterns: [words(["italy", "rome", "roma", "turin", "torino", "florence", "firenze", "bologna", "naples", "napoli", "milano", "milan",
    // 2026-12-04 L5: Catania passed as unknown.
    "catania"])] },
  // Switzerland: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Switzerland", patterns: [words(["switzerland", "zürich", "geneva", "genève", "geneve", "basel", "lausanne", "bern", "lugano", "schweiz", "suisse", "zurich", "zug",
    // 2026-12-04 L5: Swiss towns that passed as unknown, with and without the umlaut.
    "lucerne", "luzern", "winterthur", "dübendorf", "dubendorf", "solothurn"])] },
  { name: "Austria", patterns: [words(["austria", "wien", "graz", "linz", "salzburg", "innsbruck", "österreich", "vienna"])] },
  // Belgium: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Belgium", patterns: [words(["belgium", "antwerp", "ghent", "gent", "leuven", "liège", "bruxelles", "brussels",
    // 2026-12-04 L5: the Dutch spelling and two towns that passed as unknown.
    "brussel", "zaventem", "louvain-la-neuve"])] },
  { name: "Luxembourg", patterns: [words(["luxembourg"])] },
  { name: "Denmark", patterns: [words(["denmark", "odense", "copenhagen", "aarhus"])] },
  // Malmö and Gothenburg added 2026-11-04 (13 live "Malmö" rows passed).
  { name: "Sweden", patterns: [words(["sweden", "uppsala", "lund", "linköping", "linkoping", "stockholm", "malmö", "malmo", "gothenburg", "göteborg"])] },
  { name: "Norway", patterns: [words(["norway", "bergen", "trondheim", "stavanger", "oslo"])] },
  // Finland: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Finland", patterns: [words(["finland", "helsinki", "tampere",
    // 2026-12-04 L5: Espoo passed as unknown.
    "espoo"])] },
  { name: "Iceland", patterns: [words(["iceland", "reykjavík", "reykjavik"])] },
  { name: "Czech Republic", patterns: [words(["czech", "brno", "ostrava", "czechia", "praha", "prague"])] },
  { name: "Romania", patterns: [words(["romania", "cluj", "cluj-napoca", "iasi", "iași", "timisoara", "timișoara", "brasov", "bucharest"])] },
  // Serbia: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Serbia", patterns: [words(["serbia", "belgrade",
    // 2026-12-04 L5: Novi Sad passed as unknown.
    "novi sad"])] },
  { name: "Slovenia", patterns: [words(["slovenia", "ljubljana"])] },
  { name: "Lithuania", patterns: [words(["lithuania", "vilnius"])] },
  { name: "Greece", patterns: [words(["greece", "thessaloniki", "athens"])] },
  { name: "North Macedonia", patterns: [words(["north macedonia", "skopje", "ohrid", "debar"])] },
  { name: "Kosovo", patterns: [words(["kosovo", "pristina"])] },
  // The Middle East.
  // Israel: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Israel", patterns: [words(["israel", "haifa", "herzliya", "jerusalem", "petah tikva", "ra'anana", "raanana", "netanya", "beersheba", "tel aviv", "kfar saba",
    // 2026-12-04 L5: Ramat Gan and Kinneret passed as unknown.
    "ramat gan", "kinneret"])] },
  // Arabic: Dubai, Abu Dhabi (two spellings), the Emirates (two spellings), Sharjah.
  { name: "United Arab Emirates", patterns: [words(["uae", "united arab emirates", "dubai", "abu dhabi", "sharjah"]), arabic(["دبي", "أبوظبي", "ابوظبي", "الإمارات", "الامارات", "الشارقة"])] },
  // Arabic: Qatar, Doha.
  { name: "Qatar", patterns: [words(["qatar", "doha"]), arabic(["قطر", "الدوحة"])] },
  // Arabic: Saudi Arabia (the Kingdom's own word), Riyadh, Jeddah.
  { name: "Saudi Arabia", patterns: [words(["saudi arabia", "ksa", "riyadh", "jeddah"]), arabic(["السعودية", "الرياض", "جدة"])] },
  // Added 2026-11-06 (live leak: Scale AI "Kuwait City, Kuwait" passed because Kuwait had no row). Each with
  // its capital, in Latin and Arabic, so a board that writes only the city is still resolved.
  { name: "Kuwait", patterns: [words(["kuwait", "kuwait city"]), arabic(["الكويت"])] },
  // Bahrain.
  { name: "Bahrain", patterns: [words(["bahrain", "manama"]), arabic(["البحرين", "المنامة"])] },
  // Oman. "Roman" cannot match: words() puts \b before "oman".
  { name: "Oman", patterns: [words(["oman", "muscat", "salalah"]), arabic(["سلطنة عمان", "مسقط"])] },
  // Jordan: by its capital only. Bare "Jordan" is also a US surname and place name.
  { name: "Jordan", patterns: [words(["amman", "hashemite kingdom of jordan"]), arabic(["الأردن", "الاردن"])] },
  // Lebanon.
  { name: "Lebanon", patterns: [words(["lebanon", "beirut"]), arabic(["لبنان", "بيروت"])] },
  // Iraq.
  { name: "Iraq", patterns: [words(["iraq", "baghdad"]), arabic(["العراق", "بغداد"])] },
  // Egypt (MENA; EMEA boards list it).
  { name: "Egypt", patterns: [words(["egypt", "cairo"]), arabic(["مصر", "القاهرة"])] },
  // Turkey, in both spellings boards use ("türkiye" listed with and without the diacritic).
  { name: "Turkey", patterns: [words(["turkey", "izmir", "i̇zmir", "türkiye", "turkiye", "istanbul", "ankara"]), arabic(["تركيا"])] },
  // Asia-Pacific.
  { name: "Singapore", patterns: [words(["singapore"])] },
  { name: "Hong Kong", patterns: [words(["hong kong"])] },
  { name: "China", patterns: [words(["china", "shenzhen", "hangzhou", "guangzhou", "chengdu", "nanjing", "suzhou", "wuhan", "xian", "xi'an", "beijing", "shanghai"])] },
  { name: "Japan", patterns: [words(["japan", "osaka", "kyoto", "yokohama", "fukuoka", "nagoya", "sapporo", "tokyo"])] },
  { name: "South Korea", patterns: [words(["korea", "seoul"])] },
  // Taiwan: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Taiwan", patterns: [words(["taiwan", "taipei",
    // 2026-12-04 L5: Hsinchu passed as unknown.
    "hsinchu"])] },
  { name: "Malaysia", patterns: [words(["malaysia", "kuala lumpur"])] },
  // Philippines: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Philippines", patterns: [words(["philippines", "manila",
    // 2026-12-04 L5: a misspelling boards wrote and three cities that passed as unknown.
    "phillipines", "taguig", "makati", "cebu"])] },
  // Vietnam: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Vietnam", patterns: [words(["vietnam", "ho chi minh",
    // 2026-12-04 L5: Hanoi and Da Nang passed as unknown.
    "hanoi", "da nang"]),
    // 2026-12-04 L5: "VN" only in capitals, so no English word can match it.
    /\bVN\b/] },
  // Added 2026-11-04 (7 live "Bangkok" rows passed). Visa-free for Indian tourists, not for work.
  { name: "Thailand", patterns: [words(["thailand", "bangkok"])] },
  // Australia: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Australia", patterns: [words(["australia", "brisbane", "perth", "adelaide", "canberra",
    // 2026-12-04 L5: the ACT's full name passed as unknown.
    "australian capital territory", "new south wales", "queensland", "nsw", "sydney", "melbourne"])] },
  { name: "New Zealand", patterns: [words(["new zealand", "wellington", "christchurch", "auckland"])] },
  // The Americas outside the US and Canada. "(?<!new )" keeps New Mexico in the US.
  // Brazil: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Brazil", patterns: [words(["brazil", "rio de janeiro", "belo horizonte", "curitiba", "porto alegre", "florianópolis", "florianopolis", "recife", "brasília", "brasilia", "campinas", "brasil", "são paulo", "sao paulo",
    // 2026-12-04 L5: São José dos Campos passed as unknown.
    "são josé dos campos", "sao jose dos campos"])] },
  // Mexico: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Mexico", patterns: [
    // 2026-12-04 L5: "CDMX" (Ciudad de México) passed as unknown; case-insensitive, it is no English word.
    /(?<!new )\bmexico\b|\bcdmx/i,
    // 2026-12-04 L5: "MEX - Remote" and a bare "MX" passed as unknown. Capitals only, and "MX" only alone or after a comma,
    // so "mx" inside other text never resolves to Mexico.
    /,\s*MX\b|^\s*MX\s*$|\bMEX\b/,
  ] },
  // Added 2026-11-04: Thoughtworks graduate roles in Santiago and Quito reached the queue.
  { name: "Chile", patterns: [words(["chile"])] },
  // Same source.
  { name: "Ecuador", patterns: [words(["ecuador", "quito"])] },
  // Africa.
  // 2026-11-11 (Teja: "you have not built the system enough to filter this out"): Silicon Labs' three "Budapest" rows
  // passed as unknown because Hungary had no row at all. Every country below had none; each lists its capital and
  // tech cities. Names shared with an Indian place are left out (the India row decides those).
  { name: "Hungary", patterns: [words(["hungary", "budapest", "debrecen", "szeged", "magyarország"])] },
  { name: "Bulgaria", patterns: [words(["bulgaria", "sofia", "plovdiv", "varna"])] },
  { name: "Croatia", patterns: [words(["croatia", "zagreb"])] },
  { name: "Estonia", patterns: [words(["estonia", "tallinn", "tartu"])] },
  { name: "Latvia", patterns: [words(["latvia", "riga"])] },
  { name: "Slovakia", patterns: [words(["slovakia", "bratislava", "košice", "kosice"])] },
  { name: "Ukraine", patterns: [words(["ukraine", "kyiv", "kiev", "lviv", "kharkiv", "odesa", "odessa", "dnipro"])] },
  { name: "Cyprus", patterns: [words(["cyprus", "limassol", "nicosia", "larnaca"])] },
  { name: "Malta", patterns: [words(["malta", "valletta"])] },
  { name: "Argentina", patterns: [words(["argentina", "buenos aires", "córdoba, argentina", "rosario"])] },
  { name: "Colombia", patterns: [words(["colombia", "bogotá", "bogota", "medellín", "medellin", "cali, colombia"])] },
  { name: "Peru", patterns: [words(["peru", "perú", "lima, peru"])] },
  // Costa Rica: the names on this line predate L5; the row was split on 2026-12-04 so each L5 addition below carries its own why-comment.
  { name: "Costa Rica", patterns: [words(["costa rica", "san josé, costa rica", "heredia",
    // 2026-12-04 L5: Escazú passed as unknown, with and without the accent.
    "escazu", "escazú"]),
    // 2026-12-04 L5: the ISO alpha-3 "CRI", capitals only.
    /\bCRI\b/] },
  { name: "Uruguay", patterns: [words(["uruguay", "montevideo"])] },
  { name: "South Africa", patterns: [words(["south africa", "cape town", "johannesburg", "durban", "pretoria"])] },
  { name: "Nigeria", patterns: [words(["nigeria", "lagos", "abuja"])] },
  { name: "Kenya", patterns: [words(["kenya", "nairobi"])] },
  { name: "Indonesia", patterns: [words(["indonesia", "jakarta", "bandung", "bali"])] },
  { name: "Pakistan", patterns: [words(["pakistan", "karachi", "lahore", "islamabad"])] },
  { name: "Bangladesh", patterns: [words(["bangladesh", "dhaka"])] },
  { name: "Sri Lanka", patterns: [words(["sri lanka", "colombo"])] },
  // 2026-12-04 L5: countries with no row before, each named alone by a live row that passed as unknown.
  { name: "Armenia", patterns: [words(["armenia", "yerevan"])] },
  // Kazakhstan by its name and its two largest cities.
  { name: "Kazakhstan", patterns: [words(["kazakhstan", "almaty", "astana"])] },
  // Ghana by its name and capital.
  { name: "Ghana", patterns: [words(["ghana", "accra"])] },
  // Morocco by its name and its two tech cities.
  { name: "Morocco", patterns: [words(["morocco", "casablanca", "rabat"])] },
  // El Salvador by its name only ("San Salvador" contains it anyway).
  { name: "El Salvador", patterns: [words(["el salvador"])] },
  // Honduras by its name and its two largest cities.
  { name: "Honduras", patterns: [words(["honduras", "san pedro sula", "tegucigalpa"])] },
  // Panama by its name (Panama City, Florida is foreign too, so either reading drops alike).
  { name: "Panama", patterns: [words(["panama"])] },
  { name: "Mauritius", patterns: [words(["mauritius", "ebene"])] },
];

// Requirement wordings that are US-specific by their own words, each measured in the live sample.
// Country-neutral sponsorship phrases ("unable to sponsor", "without sponsorship") are deliberately
// ABSENT: on live rows they meant the UK, Poland, or an export licence.
//
// EVERY entry drops a REMOTE job too. Teja named ITAR, U.S. person, citizenship and clearance on
// 2026-10-24; asked on 2026-10-25 about the 14 live remote rows that drop only on "authorized to
// work in the US" / green card, he ruled "Drop those 14". So "Remote, USA" is kept unless its JD
// states one of these.
// ponytail: no negation handling, so "we do not require a security clearance" drops (0 live hits on
// 2026-10-25); add a negation window before the match if one shows up in a run summary.
const US_REQUIREMENT: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  // "authorized / eligible / permitted to work (for any employer) in (the) US / United States".
  { label: "authorized to work in the US", pattern: /\b(?:authori[sz]ed|eligible|permitted) to work (?:for any employer )?in (?:the )?(?:united states|u\.?s\.?a?\.?)(?![a-z])/i },
  // A green card is US-only by definition.
  { label: "green card", pattern: /\bgreen card\b/i },
  // "U.S. citizen", "US citizenship", "United States citizen". Not "country of citizenship".
  { label: "US citizenship", pattern: /\b(?:u\.?s\.?|united states) citizen(?:s|ship)?\b/i },
  // The ITAR / export-control "U.S. person" definition.
  { label: "US person (export control)", pattern: /\bu\.?s\.? persons?\b/i },
  // ITAR named outright.
  { label: "ITAR", pattern: /\bitar\b/i },
  // A security clearance: never obtainable by a foreign national. Bare "clearance" is not enough
  // (live: "mechanical fit, alignment, clearance").
  { label: "security clearance", pattern: /\bsecurity clearance\b|\bts\/sci\b/i },
];

// Member lists for the regions below, by canonical name from COUNTRIES. A region resolves to its
// members, so "Remote, EU" is outside Teja's list and inside a list that holds Germany.
const EUROPE = [
  // The UK and Ireland.
  "United Kingdom", "Ireland",
  // Every continental row in COUNTRIES.
  "France", "Germany", "Netherlands", "Spain", "Portugal", "Poland", "Italy", "Switzerland", "Austria", "Belgium",
  "Luxembourg", "Denmark", "Sweden", "Norway", "Finland", "Iceland", "Czech Republic", "Romania", "Serbia", "Slovenia",
  "Lithuania", "Greece", "North Macedonia", "Kosovo",
  // 2026-11-11 rows.
  "Hungary", "Bulgaria", "Croatia", "Estonia", "Latvia", "Slovakia", "Ukraine", "Cyprus", "Malta",
];
// The Middle East rows.
// 2026-11-06: every row added above joins, or "Remote, Middle East" would resolve to fewer countries than exist.
const MIDDLE_EAST = ["Israel", "United Arab Emirates", "Qatar", "Saudi Arabia", "Kuwait", "Bahrain", "Oman", "Jordan", "Lebanon", "Iraq", "Egypt", "Turkey"];
// North America.
const NORTH_AMERICA = ["United States", "Canada", "Mexico"];
// Latin America rows.
const LATIN_AMERICA = ["Mexico", "Brazil", "Chile", "Ecuador", "Argentina", "Colombia", "Peru", "Costa Rica", "Uruguay"];

// Regions boards write instead of a country (2026-11-04: "EMEA", "Europe", "Middle East",
// "North America", "Remote, EU" all passed as unknown). APAC and "Asia" are deliberately ABSENT:
// they contain India, so leaving them unknown keeps the job, which is the right answer for Teja
// and the safe one for anyone else.
const REGIONS: readonly { readonly patterns: readonly RegExp[]; readonly members: readonly string[] }[] = [
  // Europe and the EU ("Southern Europe" matches too).
  { patterns: [words(["europe", "european union", "eu"])], members: EUROPE },
  // EMEA: Europe, the Middle East and the African row the table has.
  { patterns: [words(["emea"])], members: [...EUROPE, ...MIDDLE_EAST, "Mauritius"] },
  // The Middle East.
  { patterns: [words(["middle east", "mena"])], members: MIDDLE_EAST },
  // North America; "NAMER" is ClickHouse's spelling (1a22e0e0 "NAMER and LatAm", 2026-11-11).
  { patterns: [words(["north america", "namer"])], members: NORTH_AMERICA },
  // 2026-11-11: the other region shorthands boards write. None contains India.
  { patterns: [words(["dach"])], members: ["Germany", "Austria", "Switzerland"] },
  { patterns: [words(["nordics", "nordic", "scandinavia"])], members: ["Denmark", "Sweden", "Norway", "Finland", "Iceland"] },
  { patterns: [words(["benelux"])], members: ["Belgium", "Netherlands", "Luxembourg"] },
  // 2026-12-04 L5: "Oceania" passed as unknown; it holds no India.
  { patterns: [words(["oceania"])], members: ["Australia", "New Zealand"] },
  { patterns: [words(["anz"])], members: ["Australia", "New Zealand"] },
  { patterns: [words(["africa"])], members: ["South Africa", "Nigeria", "Kenya", "Egypt", "Mauritius"] },
  // The whole Americas ("AMER" is MongoDB's spelling).
  { patterns: [words(["americas", "amer"])], members: [...NORTH_AMERICA, ...LATIN_AMERICA] },
  // Latin America.
  { patterns: [words(["latam", "latin america", "south america"])], members: LATIN_AMERICA },
];

// Every country a piece of text names, by canonical name, regions expanded to their members.
// Used for job locations AND for the user's own list entries, so "USA" in Settings and
// "Remote, USA" on a job resolve alike.
function countriesIn(text: string): Set<string> {
  // A Set, because one part can name a country twice ("San Francisco, CA, USA").
  const named = new Set(COUNTRIES.filter(({ patterns }) => patterns.some((pattern) => pattern.test(text))).map(({ name }) => name));
  // Each region the text names adds all its members.
  for (const region of REGIONS) {
    // Members join the set; a region never removes anything.
    if (region.patterns.some((pattern) => pattern.test(text))) for (const member of region.members) named.add(member);
  }
  // The places this text names.
  return named;
}

// The JD's own location line, for a board location that names no place ("In-Office", "Hybrid",
// "2 Locations", null). Live Cloudflare JDs write "Available Locations: Lisbon, or London",
// "Position Location: Austin, TX | Lisbon, Portugal", or "Available Locations Austin, US" with no
// colon. The label must OPEN a line (stripHtml turns each <p> into one), so "Relocation:",
// "Headquarters location: San Francisco" and "Interview location:" never read as where the job
// is (code review, 2026-11-04). A label word (available/position/job/office/work) or a colon is
// required. The capture runs to the line end.
const JD_LOCATION_LINE = /^\s*(?:(?:available|position|job|office|work)\s+locations?\b\s*:?|locations?\s*:)\s*(.+)$/im;

// A real location list fits well inside this. A longer "line" means prose ran into it (a JD with no
// paragraph breaks), and judging that text could drop on a country named in passing, so it is
// treated as no line at all (fail-open). Long enough for seven cities with countries.
const JD_LOCATION_MAX_CHARS = 300;

// Read the JD's location line, or null when the JD has none (or none that is plainly a list).
function jdLocationLine(description: string | null): string | null {
  // Plain text with line breaks, so the capture ends where the paragraph ends.
  const text = stripHtml(description) ?? "";
  // The first line that opens with a location label.
  const match = text.match(JD_LOCATION_LINE);
  // No such line.
  if (match === null) return null;
  // The list itself, trimmed.
  const line = match[1]!.trim();
  // Too short to name a place, or too long to be only a list: no line.
  return line.length >= 2 && line.length <= JD_LOCATION_MAX_CHARS ? line : null;
}

// A remote part or clause that says it is open (worldwide, anywhere, global) or names a region holding India (APAC,
// Asia) is open, never locked. Module level since 2026-11-18: the board rule and the JD lock rule read the same list.
const OPEN_OR_INDIA_REGION = words(["apac", "asia", "asia-pacific", "asia pacific", "global", "globally", "worldwide", "anywhere", "international", "the world"]);

// A JD sentence that says WHERE the remote work may be done: a work word, then "anywhere in <places>" in the same
// sentence. The work word is required so "our product serves hospitals anywhere in the US" (a market, not a work
// location) never reads as a lock. The capture is the place list; [^\n] so the sentence cut below decides its end.
const JD_ANYWHERE_IN = /\b(?:remote(?:ly)?|work(?:ed|ing)?|performed|executed|based|located|reside)\b[^\n]{0,80}?\banywhere in\s+([^\n]{2,160})/i;

// A UTC/GMT window ("GMT-5 to GMT+1", "UTC-8 - UTC-3"). Each side's offset is optional (bare "UTC" is +0). The minus
// sign may be the Unicode one. Hours with optional ":30"/":45" minutes.
const TZ_WINDOW = /\b(?:GMT|UTC)\s*([+\-−]\s*\d{1,2}(?::\d{2})?)?\s*(?:to|through|and|-|–|—)\s*(?:GMT|UTC)\s*([+\-−]\s*\d{1,2}(?::\d{2})?)?/i;

// The window is a REQUIREMENT only when the sentence says so. An "overlap with" ask is satisfiable from India by shifting
// a few hours, so it is never read as a lock (fail-open, CLAUDE.md section 6).
const TZ_REQUIRED = /\b(?:required|requires|must|only)\b/i;
// The overlap wording that turns a window into a soft ask.
const TZ_OVERLAP = /\boverlap/i;

// IST, the offset Teja works in (UTC+5:30), as hours.
const IST_OFFSET_HOURS = 5.5;

// One "+5:30"-style offset as hours; a missing offset is UTC itself.
function offsetHours(raw: string | undefined): number {
  // Bare GMT/UTC.
  if (raw === undefined) return 0;
  // Unicode minus to ASCII, spaces out, so one regex reads every spelling.
  const clean = raw.replace("−", "-").replace(/\s/g, "");
  // Sign, hours, optional minutes. The TZ_WINDOW capture guarantees this shape.
  const [, sign, hours, minutes] = clean.match(/^([+-])(\d{1,2})(?::(\d{2}))?$/)!;
  // Signed hours with the minutes as a fraction.
  return (sign === "-" ? -1 : 1) * (Number(hours) + Number(minutes ?? "0") / 60);
}

// The JD's remote lock, as the quoted sentence, or null when the JD states none Teja can meet. Two signals, each read one
// sentence at a time: "anywhere in <places>" naming places none of which is authorised, and a REQUIRED time-zone window
// that excludes IST. Anything unclear (no place resolved, an open word, India named, an overlap ask) is no lock.
function jdRemoteLock(description: string | null, authorized: ReadonlySet<string>): string | null {
  // Plain text, so markup cannot split a sentence.
  const text = stripHtml(description);
  // No JD: no lock (missing data is never a drop).
  if (text === null) return null;
  // Sentences: a line break, or a full stop that is not part of an initialism ("U.S.", "D.C." keep going).
  const sentences = text.split(/\n|(?<!\b[A-Z])\.(?:\s|$)/);
  // Each sentence on its own, so a place in one sentence never pairs with a work word in another.
  for (const sentence of sentences) {
    // The "anywhere in" form.
    const anywhere = sentence.match(JD_ANYWHERE_IN);
    // Its place list, judged only when it names a place, none authorised, and no open or India-holding region.
    if (anywhere !== null && !OPEN_OR_INDIA_REGION.test(anywhere[1]!)) {
      // The places the list names, regions expanded.
      const named = countriesIn(anywhere[1]!);
      // Named and none reachable: a lock.
      if (named.size > 0 && ![...named].some((name) => authorized.has(name))) return sentence.trim();
    }
    // The time-zone form.
    const window = sentence.match(TZ_WINDOW);
    // Judged only when the sentence requires it and is not an overlap ask.
    if (window !== null && TZ_REQUIRED.test(sentence) && !TZ_OVERLAP.test(sentence)) {
      // Both ends as hours.
      const [a, b] = [offsetHours(window[1]), offsetHours(window[2])];
      // Outside [low, high] means IST cannot meet it. A wrap-around window ("UTC+10 to UTC-8") reads as the wide span
      // and keeps, which is the safe direction.
      if (IST_OFFSET_HOURS < Math.min(a, b) || IST_OFFSET_HOURS > Math.max(a, b)) return sentence.trim();
    }
  }
  // No lock stated.
  return null;
}

// Run the gate over one job against the user's work-authorised countries.
// `remotePolicy` is REQUIRED, not optional with a default: every caller must say which reading
// of remote it applies, so a forgotten argument cannot silently restore the 10-24 behaviour.
export function screenWorkAuth(
  job: WorkAuthJob,
  authorizedCountries: readonly string[] | null,
  remotePolicy: RemoteLocationPolicy,
): WorkAuthVerdict {
  // Unset: open, and say so, because an open gate drops nothing and that should be visible.
  if (authorizedCountries === null) {
    return { drop: false, warning: "work_auth gate open: search_preferences.work_authorized_countries is not set" };
  }
  // The user's entries, resolved through the same table the jobs are read with.
  const resolved = authorizedCountries.map((entry) => ({ entry, names: countriesIn(entry) }));
  // The canonical countries the user may work in.
  const authorized = new Set(resolved.flatMap(({ names }) => [...names]));
  // Entries that resolve to nothing are reported: a typo must not silently narrow the list.
  const unknown = resolved.filter(({ names }) => names.size === 0).map(({ entry }) => entry);
  // The warning, if any, travels with whatever verdict follows.
  const warning = unknown.length > 0 ? `work_authorized_countries entries not recognised: ${unknown.join(", ")}` : null;
  // A keep, carrying the warning when there is one.
  const keep = (): WorkAuthVerdict => (warning === null ? { drop: false } : { drop: false, warning });
  // NOTHING resolved (Settings is free text, so ["Inida"] is one slip away): an empty set would read
  // as "authorised nowhere" and drop every on-site job, India included. Treat it as never set
  // (section 6). A PARTIAL typo (["Inida", "Nepal"]) still narrows the list; the warning names it.
  if (authorized.size === 0) {
    return { drop: false, warning: `work_auth gate open: no work_authorized_countries entry recognised (${authorizedCountries.join(", ")})` };
  }

  // A location string split into its separate parts, blanks removed so "Belfast;" is one part.
  const splitParts = (text: string): string[] => text.split(PART_SEPARATOR).map((part) => part.trim()).filter((part) => part !== "");
  // A part is provably elsewhere when it names at least one place, none of them authorised, and
  // (under 'any' only) does not say remote. Under 'unlocked_or_authorized' a remote part that
  // names places is judged by those places, which is Teja's 11-04 "no country-locked remote".
  // Each part's places, resolved once: countriesIn runs ~70 regexes, and one part is asked about
  // up to three times below (code review, 2026-11-04).
  const placesOf = new Map<string, Set<string>>();
  // The cached lookup.
  const places = (part: string): Set<string> => {
    // Resolve on first ask.
    if (!placesOf.has(part)) placesOf.set(part, countriesIn(part));
    // Always set by now.
    return placesOf.get(part)!;
  };
  const isElsewhere = (part: string): boolean => {
    // The places this part names.
    const names = places(part);
    // No place named: unknown, or a bare "Remote". Never provably elsewhere.
    if (names.size === 0) return false;
    // One authorised place makes the part reachable.
    if ([...names].some((name) => authorized.has(name))) return false;
    // Elsewhere, unless the old policy treats every remote part as reachable.
    return remotePolicy === "unlocked_or_authorized" || !REMOTE.test(part);
  };

  // The board location's parts, plus Ashby's secondary locations as parts of their own (pending R, 2026-11-20): they
  // are places the posting names, so every rule below judges them exactly as it judges the free text.
  const parts = [...splitParts(job.locationRaw ?? ""), ...job.board.secondaryLocations];
  // The location as the reasons quote it, secondary places included, so a drop is diagnosable from the run summary.
  const shownLocation = parts.join("; ");
  // True when some part is in a country the user may work in.
  const anyAuthorized = parts.some((part) => [...places(part)].some((name) => authorized.has(name)));

  // LOCATION: drop only when EVERY part is provably elsewhere. One remote-and-open, authorised or
  // unknown part means the job can be done somewhere allowed, or we cannot tell.
  if (parts.length > 0 && parts.every(isElsewhere)) {
    // Say which kind of lock matched, so the run summary reads truthfully.
    const kind = parts.some((part) => REMOTE.test(part)) ? "remote, locked to places" : "on-site/hybrid";
    // Quote the location so a wrong drop is diagnosable from the run summary.
    return { drop: true, code: "work_auth", reason: `location "${shownLocation}" is ${kind} outside the work-authorised countries` };
  }

  /* REMOTE BESIDE FOREIGN OFFICES (2026-11-11, Anthropic ec3a6b39: "Remote-Friendly (Travel-Required) | San Francisco,
     CA | Seattle, WA | New York City, NY" passed as open remote). A remote part that names no place, listed only beside
     parts that ALL name places outside the list, is remote FROM those places, not open to anywhere. Only under
     'unlocked_or_authorized' (Teja's 11-04 "no country-locked remote"); a lone "Remote", or one beside an unknown or
     authorised part, is still kept. */
  const placed = parts.filter((part) => places(part).size > 0);
  // The parts that name no place: for this rule each must say remote, so "2 Locations" never counts.
  const unplaced = parts.filter((part) => places(part).size === 0);
  // OPEN_OR_INDIA_REGION (module level) marks a remote part that is open, never "remote from those offices": the 11-04
  // test "Home Based - Americas; Home Based - APAC" stays kept.
  // Drop when every placed part is elsewhere and every other part is a bare remote with no open or India-holding region.
  if (remotePolicy === "unlocked_or_authorized" && placed.length > 0 && unplaced.length > 0 && placed.every(isElsewhere) && unplaced.every((part) => REMOTE.test(part) && !OPEN_OR_INDIA_REGION.test(part))) {
    // Quoted, so a wrong drop is diagnosable from the run summary.
    return { drop: true, code: "work_auth", reason: `location "${shownLocation}" is remote alongside offices outside the work-authorised countries only` };
  }

  /* ASHBY REMOTE HQ COUNTRY (orch ruling B, 2026-11-20 23:55 IST; Ramp 644d66ae). A bare "Remote" whose Ashby payload
     says workplaceType "Remote", lists no secondary location (boardLocationHints leaves remoteHqCountry null otherwise)
     and names an addressCountry outside the list is remote from that country. A missing or unrecognised country keeps
     (Teja: unknown location passes). Only under 'unlocked_or_authorized'. The reason starts "ashby_remote_hq_country:"
     so a veto can find this group by grep and undo it as one. */
  const hq = job.board.remoteHqCountry;
  // Applied only past a bare "Remote"; any other text has already been judged on its own words above.
  if (remotePolicy === "unlocked_or_authorized" && hq !== null && BARE_REMOTE.test(job.locationRaw ?? "")) {
    // The country, resolved through the same table as everything else ("USA" and "United States" alike).
    const hqPlaces = places(hq);
    // Named and none authorised: the lock.
    if (hqPlaces.size > 0 && ![...hqPlaces].some((name) => authorized.has(name))) {
      // The marker first, then the evidence.
      return { drop: true, code: "work_auth", reason: `ashby_remote_hq_country: bare "Remote" posting whose Ashby addressCountry is "${hq}", outside the work-authorised countries` };
    }
  }

  // JD LOCATION LINE: only when the board location names no place at all and does not say
  // remote. A bare "Remote" is open by Teja's ruling, so its JD is not second-guessed, and a board
  // location that names any place has already decided above.
  const boardNamesNothing = parts.every((part) => places(part).size === 0 && !REMOTE.test(part));
  // The JD's own line, read only in that case.
  const line = boardNamesNothing ? jdLocationLine(job.description) : null;
  // Drop only when every part of the line is provably elsewhere, exactly as for the board string.
  if (line !== null) {
    // The line's parts.
    const lineParts = splitParts(line);
    // The same all-parts test.
    if (lineParts.length > 0 && lineParts.every(isElsewhere)) {
      // Quote both, since the board string alone would not explain the drop.
      return { drop: true, code: "work_auth", reason: `JD location "${line}" is outside the work-authorised countries (board location "${job.locationRaw ?? ""}")` };
    }
  }

  /* TITLE (2026-11-11, MongoDB 93f8e874 "SWE Intern, AMER" with NO board location). Read only when neither the board
     location nor the JD's location line names any place: then the title's own places decide, by the same rule (drop
     only when it names places and none is authorised). "Software Engineer (India)" keeps; a title naming no place keeps. */
  const lineNamesNothing = line === null || splitParts(line).every((part) => places(part).size === 0);
  // Only in that case.
  if (boardNamesNothing && lineNamesNothing) {
    // Every place the title names, regions expanded.
    const titlePlaces = countriesIn(job.title);
    // Named places, none authorised.
    if (titlePlaces.size > 0 && ![...titlePlaces].some((name) => authorized.has(name))) {
      // Quote the title, since the board location is empty.
      return { drop: true, code: "work_auth", reason: `title "${job.title}" names only places outside the work-authorised countries (board location "${job.locationRaw ?? ""}")` };
    }
  }

  /* JD REMOTE LOCK (2026-11-18, pending parcel 1: Quora 07b20985 "Remote - Multiple Locations" + "performed remotely
     from anywhere in the US or Canada"; ElevenLabs fb6d35e4 "Remote" + "anywhere in Europe and the US East Coast ...
     GMT-5 to GMT+1 timezones required"). The board said remote and named no place, so everything above kept them as
     open remote; the country lock was only in the JD. Teja's 11-04 ruling drops country-locked remote, so the JD's own
     lock decides here. Read only when the board location names no place at all (a board place has already decided)
     and only under 'unlocked_or_authorized' ('any' keeps every remote by definition). */
  const boardPlaceless = parts.every((part) => places(part).size === 0);
  // The lock, if the JD states one; null keeps.
  const lock = boardPlaceless && remotePolicy === "unlocked_or_authorized" ? jdRemoteLock(job.description, authorized) : null;
  // A lock found: drop, quoting the JD's own words so a wrong drop is diagnosable from the run summary.
  if (lock !== null) {
    return { drop: true, code: "work_auth", reason: `JD locks remote work outside the work-authorised countries: "${lock}" (board location "${job.locationRaw ?? ""}")` };
  }

  // TEXT: a JD that legally requires US status, unless the user may work in the US or some
  // location part is in an authorised country (there the footer is boilerplate: Roblox, Gurugram).
  if (!authorized.has("United States") && !anyAuthorized) {
    // The first US-specific requirement the description states, if any.
    const hit = US_REQUIREMENT.find(({ pattern }) => pattern.test(job.description ?? ""));
    // Name the requirement family that matched.
    if (hit !== undefined) {
      return { drop: true, code: "work_auth", reason: `JD requires ${hit.label}; location "${job.locationRaw ?? ""}"` };
    }
  }

  // No positive signal: keep. Missing data is never a rejection.
  return keep();
}

// ---- "Pay band UK/US only" (finding N2; Teja ruled option C, 2026-11-07 10:14 IST) ----
// A remote job can say "Remote anywhere" and still list pay only for the UK/US (Circuithub:
// "UK £80k–£125k · US $125k–$250k"). Teja ruled such a job is NEVER dropped: the approval card shows
// a chip and he decides per row. So this is a separate pure function, not part of screenWorkAuth,
// and nothing here can change a verdict. The web bundles this file (apps/web imports it by relative
// path), so it must stay browser-safe: no Deno APIs, no npm:/jsr:/node: imports.

// The one chip text. A closed literal, so the card can only ever render this exact string.
export const PAY_BAND_UK_US_ONLY = "Pay band UK/US only" as const;

// A UK/US place, then a salary-sized amount in the same sentence ("UK £80k", "US based
// applicants, the salary range is $97,600", "San Francisco Bay Area & NYC Metro: $149,000").
// CASE-SENSITIVE on purpose: lower-case "us" is the English word ("join us: $120,000").
// Salary-sized means "80k" or "97,600" (2-3 digits then k or ,ddd): "USD 2,000" (a learning budget),
// "$500M" and "$1B" (funding) never match. [^.\n] keeps the pair inside one sentence or line.
// The amount-first order ("$125k (US)") is matched too, by the mirrored regex below.
// The place, kept as its own regex so both orders share one list and cannot drift apart.
const PAY_BAND_PLACE = /\b(?:UK|U\.K\.|US|U\.S\.|USA|United States|United Kingdom|London|San Francisco|Bay Area|NYC|New York|Seattle)\b/;
// The salary-sized amount: "$125k", "£80,000", "125k USD", "USD 125k". Every form demands 2-3 digits
// then ",ddd" or "k" then a word boundary, so "$k", "$-5k", "$125kk" and a lone "$" or "USD" never
// match (CLAUDE.md §6: a malformed amount must not become a pay band). A currency CODE is never a place:
// "USD" is not "US" because \bUS\b needs a boundary after the S.
const PAY_BAND_AMOUNT = /(?:[£$]\s?\d{2,3}(?:,\d{3}|k)\b|\d{2,3}(?:,\d{3}|k)\s?(?:USD|GBP)\b|\b(?:USD|GBP)\s?\d{2,3}(?:,\d{3}|k)\b)/;
// Place, then the amount in the same sentence ("UK £80k").
const PAY_BAND_PLACE_THEN_AMOUNT = new RegExp(String.raw`${PAY_BAND_PLACE.source}[^.\n]{0,60}?${PAY_BAND_AMOUNT.source}`);
// The amount, then the place in the same sentence ("$125k (US)"). The same 60-char, one-sentence window.
const PAY_BAND_AMOUNT_THEN_PLACE = new RegExp(String.raw`${PAY_BAND_AMOUNT.source}[^.\n]{0,60}?${PAY_BAND_PLACE.source}`);

// Any India pay or place in the JD: then the band is not UK/US ONLY, so no chip.
const PAY_BAND_INDIA = /₹|\bINR\b|\bLPA\b|\bIndia\b/i;

// The chip for one job, or null. Remote jobs only: an on-site UK/US job is already judged by its
// location. Missing data is never a claim (CLAUDE.md §6): no JD or no board text gives null.
export function payBandRegionWarning(job: { readonly locationRaw: string | null; readonly description: string | null }): typeof PAY_BAND_UK_US_ONLY | null {
  // Only a board location that says remote is in scope.
  if (job.locationRaw === null || !REMOTE.test(job.locationRaw)) return null;
  // The JD as plain text, so markup between the place and the amount cannot hide the pair.
  const text = job.description === null ? null : stripHtml(job.description);
  // No readable JD: nothing to claim.
  if (text === null) return null;
  // India pay or place anywhere: the band is not UK/US only.
  if (PAY_BAND_INDIA.test(text)) return null;
  // The chip when a UK/US place and a salary-sized amount share a sentence, in either order.
  return PAY_BAND_PLACE_THEN_AMOUNT.test(text) || PAY_BAND_AMOUNT_THEN_PLACE.test(text) ? PAY_BAND_UK_US_ONLY : null;
}
