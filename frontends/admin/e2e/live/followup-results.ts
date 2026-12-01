export const followupDays = [0, 1, 3, 7];
export const followupPatients = Array.from({ length: 8 }, (_, i) => `SYN-${901 + i}`);
export const followupVisits = followupPatients.flatMap(patient =>
  followupDays.filter(day => !(patient === "SYN-903" && day === 3) && !(patient === "SYN-907" && day === 7))
    .map(day => ({ patient, day })));

const features = [
  { prefix: "PC", ion: "+AcO", slope: 0, chains: ["14:0_16:0", "16:0_16:0", "16:0_18:0", "16:0_18:1", "16:0_18:2", "16:0_20:4", "16:0_22:6", "18:0_18:1", "18:0_20:4", "18:0_22:6", "18:1_18:2", "18:1_20:4"] },
  { prefix: "PE", ion: "+H", slope: 0, chains: ["16:0_18:0", "16:0_18:1", "16:0_18:2", "16:0_20:4", "16:0_22:6", "18:0_18:1", "18:0_18:2", "18:0_20:4", "18:0_22:6", "18:1_18:2", "18:1_20:4", "18:1_22:6"] },
  { prefix: "LPC", ion: "+AcO", slope: 1.1, chains: ["14:0", "15:0", "16:0", "16:1", "17:0", "18:0", "18:1", "18:2", "20:3", "20:4", "22:5", "22:6"] },
  { prefix: "SM", ion: "+H", slope: 0, chains: ["16:0", "16:1", "18:0", "18:1", "20:0", "20:1", "22:0", "22:1", "23:0", "24:0", "24:1", "26:1"].map(chain => `d18:1/${chain}`) },
  { prefix: "Cer", ion: "+H", slope: 0.82, chains: ["16:0", "17:0", "18:0", "18:1", "20:0", "22:0", "22:1", "23:0", "24:0", "24:1", "25:0", "26:0"].map(chain => `d18:1/${chain}`) },
  { prefix: "TAG", ion: "+NH4", slope: -1.05, chains: ["46:1", "48:0", "48:1", "48:2", "50:1", "50:2", "52:2", "52:3", "52:4", "54:3", "54:5", "56:4"] },
];

type PlasmaSample = { code: string; patient: string; day: number };
type Controls = { blanks: string[]; pooled: string[] };

// Make repeatable positive peak areas on a log scale. The same patient offset persists across visits, while
// each feature has its own baseline, response size and analytical noise.
export function resultsForFollowup(samples: PlasmaSample[], controls: Controls, seed = 901) {
  let state = seed >>> 0;
  const uniform = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const jitter = (width: number) => (uniform() + uniform() - 1) * width;
  const offsets = new Map(followupPatients.map((patient, i) => [patient, (i - 3.5) * 0.12 + jitter(0.09)]));
  const { blanks, pooled } = controls;
  const headers = [
    ["Sample Name", ...samples.map(sample => sample.code), ...blanks, ...pooled],
    ["Sample Type", ...samples.map(() => "Unknown"), ...blanks.map(() => "Blank"), ...pooled.map(() => "Quality Control")],
  ];
  const rows = features.flatMap(({ prefix, ion, slope, chains }) => chains.map(chain => {
    const baseline = 15 + uniform() * 6;
    const effect = slope * (0.55 + uniform() * 0.9) + jitter(0.14);
    const patientFeature = new Map(followupPatients.map(patient => [patient, jitter(0.48)]));
    const areas = samples.map(({ patient, day }) =>
      2 ** (baseline + offsets.get(patient)! + patientFeature.get(patient)! + effect * Math.log2(1 + day) / 3 + jitter(0.37)));
    const mean = areas.reduce((sum, area) => sum + area, 0) / areas.length;
    return [
      `${prefix}(${chain})${ion}`, ...areas.map(area => Math.round(area)),
      ...blanks.map(() => uniform() < 0.08 ? Math.max(1, Math.round(mean * 0.003)) : "N/A"),
      ...pooled.map(() => Math.round(mean * (1 + jitter(0.1)))),
    ];
  }));
  return `${[...headers, ...rows].map(row => row.join("\t")).join("\n")}\n`;
}
