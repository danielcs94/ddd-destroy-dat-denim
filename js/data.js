/* =========================================================
   DDD — content. Edit this file to change texts, photos and pieces.
   Photo numbers = file names in assets/img and assets/thumb (e.g. 89 → 89.webp).
   ========================================================= */

// TODO: fill in Miya's real contact details (left empty = link does nothing)
const CONFIG = {
  instagramHandle: "destroydatdenim",           // e.g. "destroydatdenim" (without @)
  email: "destroydatdenim@gmail.com",
};

// Original camera file name for each exported photo (used as archival captions)
const IMG = {1:"IMG_6595",2:"IMG_6598",7:"IMG_6628",8:"IMG_6629",9:"IMG_6647",10:"IMG_6663",13:"IMG_6672",15:"IMG_6679",16:"IMG_6686",17:"IMG_9695",22:"IMG_9759",23:"IMG_9768",26:"IMG_9819",28:"IMG_9821",36:"IMG_9829",41:"IMG_9834",45:"IMG_9838",47:"IMG_9840",61:"IMG_9854",64:"IMG_9857",66:"IMG_9859",82:"IMG_9875",86:"IMG_9902",89:"IMG_9953",91:"IMG_9955",92:"IMG_9964",93:"IMG_9967",94:"IMG_9972",95:"IMG_9977",96:"IMG_9992",97:"IMG_9999",98:"IMG_0004",99:"IMG_0007",102:"IMG_0011",104:"IMG_0014",107:"IMG_6863",113:"IMG_6869",124:"IMG_6880",128:"IMG_6884",139:"IMG_6896",140:"IMG_6897",142:"IMG_6899",147:"IMG_6904",153:"IMG_6911",155:"IMG_6914",156:"IMG_6915",158:"IMG_6918",162:"IMG_6922",164:"IMG_6924",166:"IMG_6926",173:"IMG_6937",174:"IMG_6938",175:"IMG_6939",177:"IMG_6941",180:"IMG_6944",181:"IMG_6945",201:"IMG_6967",211:"IMG_6978",213:"IMG_6980",216:"IMG_6985",217:"IMG_6986",227:"IMG_7000",230:"IMG_7004",231:"IMG_7005",236:"IMG_7010",241:"IMG_7015",246:"IMG_7022",252:"IMG_7029",260:"IMG_7037",261:"IMG_7038",262:"IMG_7039",263:"IMG_7040",264:"IMG_7042",265:"IMG_7043",266:"IMG_7044",267:"IMG_7046",268:"IMG_7047",270:"IMG_7049",271:"IMG_7051",272:"IMG_7052",273:"IMG_7054",274:"IMG_7055",275:"IMG_7056",277:"IMG_7059",279:"IMG_7061",282:"IMG_7064",284:"IMG_7066",289:"IMG_7071",293:"IMG_7075",295:"IMG_7077",299:"IMG_7081",302:"IMG_7084",303:"IMG_7085",305:"IMG_7087",308:"IMG_7090",310:"IMG_7093",312:"IMG_7095",332:"IMG_7117",345:"IMG_7130"};

// ARCHIVE_001 — Coastal. Captions in Miya's archive style ("IMG_xxxx.jpg / note")
const COASTAL = [
  { n: 7,   cap: "Open jacket, low tide" },
  { n: 10,  cap: "Walking out" },
  { n: 16,  cap: "Sitting it out" },
  { n: 22,  cap: "In the rock pool" },
  { n: 92,  cap: "Jacket on rocks" },
  { n: 28,  cap: "Waist-deep" },
  { n: 41,  cap: "Floating" },
  { n: 47,  cap: "Last light" },
  { n: 61,  cap: "Wet tank, raw fly" },
  { n: 94,  cap: "Spray" },
  { n: 86,  cap: "Dusk" },
  { n: 89,  cap: "At the waterline" },
  { n: 98,  cap: "" },
  { n: 102, cap: "Rocky tidal flat" },
];

// ARCHIVE_002 — Asphalt. The draggable pile.
const ASPHALT = [
  { n: 139, cap: "Doorway" },
  { n: 156, cap: "Fly" },
  { n: 174, cap: "Wall" },
  { n: 177, cap: "Arms out" },
  { n: 180, cap: "Mono" },
  { n: 142, cap: "d'" },
  { n: 217, cap: "Black door" },
  { n: 236, cap: "Cap down" },
  { n: 260, cap: "Stairwell" },
  { n: 262, cap: "Rail" },
  { n: 289, cap: "Balloon" },
  { n: 299, cap: "Tag wall" },
  { n: 162, cap: "Collar" },
  { n: 241, cap: "White loops" },
];

// Pieces. flat = flat-lay photo, worn = photos on body (first one shows on hover).
// TODO: check names / descriptions with Miya — written from the photos.
const PIECES = [
  // set: true → shown in "The Muji Set" block; everything else goes under "1 of 1"
  // preorder: shows a PRE-ORDER stamp + this text (delete the field to remove it)
  // P01 + P02 are DROP 01 and on sale (price, sizes and stock live in the shop database, api/seed.sql)
  // cover/hover = vertical photos for the card; gallery = horizontal photos inside the piece
  { code: "P01", name: "The Muji Jacket",          series: "Drop 01",     flat: 92,  worn: [17, 7, 95, 93, 94],
    cover: "assets/img/muji/v31.webp", hover: "assets/img/muji/v22.webp",
    gallery: ["assets/img/muji/h25.webp", "assets/img/muji/h26.webp", "assets/img/muji/h21.webp", "assets/img/muji/h29.webp", "assets/img/muji/h28.webp"],
    price: 200, guide: "jacket", set: true, preorder: "Opens 12.12",
    spec: { Fabric: "100% Japanese selvedge denim", Colour: "Blue", Fit: "Straight / baggy", "Made in": "Morocco" },
    note: "Selvedge denim. Oversized. Part of the Muji Set. Works alone. Works together." },
  { code: "P02", name: "The Muji Pants",           series: "Drop 01",     flat: 64,  worn: [96, 2, 61, 15, 89, 82],
    cover: "assets/img/muji/v23.webp", hover: "assets/img/muji/v24.webp",
    gallery: ["assets/img/muji/h29.webp", "assets/img/muji/h27.webp", "assets/img/muji/h21.webp", "assets/img/muji/h28.webp"],
    price: 190, guide: "jean", set: true, preorder: "Opens 12.12",
    spec: { Fabric: "100% Japanese selvedge denim", Colour: "Blue", Fit: "Straight / baggy", "Made in": "Morocco" },
    note: "Straight. Raw. Simple. The kind of jean you keep for years. Part of the Muji Set. Works alone. Works together." },
  // both pieces together — not a product of its own: the bag gets the jacket + the pants, and the set price
  { code: "SET", name: "The Muji Set — Jacket + Pants", series: "Drop 01", flat: 92, worn: [17],
    cover: "assets/img/muji/v22.webp", hover: "assets/img/muji/v31.webp",
    gallery: ["assets/img/muji/h28.webp", "assets/img/muji/h27.webp", "assets/img/muji/h29.webp", "assets/img/muji/h21.webp", "assets/img/muji/h25.webp", "assets/img/muji/h26.webp"],
    price: 380, bundle: ["P01", "P02"], set: true, preorder: "Opens 12.12",
    spec: { Includes: "The Muji Jacket + The Muji Pants", Fabric: "100% Japanese selvedge denim", Colour: "Blue", Fit: "Straight / baggy", "Made in": "Morocco" },
    note: "The full look: jacket and pants together, for less than buying them apart." },
  { code: "P03", name: "d' Pants",                 series: "002_Asphalt", flat: 216, worn: [155, 140, 147, 153, 211, 213, 181],
    spec: { Colour: "Indigo blue", Fit: "Balloon" },
    note: "The d' mark, bleached onto the thigh." },
  { code: "P04", name: "Asymmetrical Jacket",      series: "002_Asphalt", flat: 266, worn: [128, 124, 175, 164, 201, 267],
    spec: { Colour: "Green", Fit: "Cropped, baggy" },
    note: "Closes off-centre. Three d's stacked on the chest." },
  { code: "P05", name: "Earthwashed Jeans",        series: "002_Asphalt", flat: 263, worn: [227, 230, 231, 246, 264, 265],
    spec: { Colour: "Brown", Fit: "Straight" },
    note: "Faded, dirty-pink under flash, earth brown in the street." },
  { code: "P06", name: "Camo Carpenter",           series: "002_Asphalt", flat: 270, worn: [271],
    spec: { Colour: "Light camo", Fit: "Baggy", Details: "Knee pockets, hammer holder" },
    note: "Camo, faded until it barely hides anything." },
  { code: "P07", name: "Sage Jeans",               series: "002_Asphalt", flat: 272, worn: [273],
    spec: { Colour: "Sage green", Fit: "Straight", Details: "Military lining on the sides" },
    note: "Pale sage, with military lining down the sides." },
  { code: "P08", name: "Utility Vest",             series: "002_Asphalt", flat: 275, worn: [277, 274],
    spec: { Fabric: "Olive canvas", Detail: "Navy cord collar, tag on back", Pockets: "Four" },
    note: "Destroy Dat Denim written across the back like a tag." },
  { code: "P09", name: "Balloon Trousers",         series: "002_Asphalt", flat: 284, worn: [282, 345, 303, 308, 332],
    spec: { Fabric: "Cream cotton", Detail: "Gathered at the ankle", Fit: "Balloon" },
    note: "Enough fabric to move like a skirt when you kick." },
];

// Size guides, garment measured flat, in cm. Pieces point here with `guide: "jacket" | "jean"`.
// TODO Miya: fill in the real measurements. While `rows` is empty the shop shows "measurements on request".
const SIZE_GUIDES = {
  jacket: {
    cols: ["Chest", "Length", "Shoulder", "Sleeve"],
    rows: {
      // S: [60, 66, 52, 60],
    },
    note: "Oversized fit. Take your usual size for a loose look, one down for a closer fit.",
  },
  jean: {
    cols: ["Waist", "Hip", "Rise", "Inseam", "Leg opening"],
    rows: {
      // 30: [40, 52, 30, 82, 22],
    },
    note: "Raw selvedge: expect around 1 cm of stretch in the waist with wear.",
  },
};

// Stop-motion sequences in assets/frames (prefix + photo number)
// keep: how many frames of that look are shown (picked evenly); remove it to show them all
const DOOR = {
  a: { range: [[181, 186], [195, 210]], label: "LOOK A", keep: 15 },
  b: { range: [[243, 258]],             label: "LOOK B", keep: 11 },
  c: { range: [[314, 314], [320, 320], [322, 322], [329, 329]], label: "LOOK C" }, // only the well-lit frames (346 dropped: too bright)
};
