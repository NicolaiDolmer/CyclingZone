// Offline sample data. The palettes are curated art inputs, not population estimates.
const skin = [
  ['#f3c1a4', '#dca082'], ['#dcb08a', '#b88062'], ['#c18963', '#9d6146'],
  ['#a56849', '#7b4630'], ['#71442e', '#4b2b20'], ['#4c3025', '#352119'],
];
const hair = [
  ['#24201d', '#161313'], ['#503626', '#302217'], ['#93653d', '#634326'],
  ['#c29b60', '#8e6e42'], ['#85513a', '#5a3426'],
];
const nations = [
  ['dk', [0, 0, 1, 0, 2, 1, 0, 2, 1, 0], [3, 2, 1, 3, 0, 4, 2, 1, 0, 3]],
  ['be', [1, 0, 2, 1, 0, 3, 2, 1, 0, 1], [1, 3, 0, 2, 3, 0, 0, 1, 4, 2]],
  ['fr', [0, 1, 2, 1, 3, 4, 2, 1, 0, 5], [2, 1, 0, 2, 0, 0, 1, 1, 3, 0]],
  ['it', [1, 2, 2, 1, 3, 0, 1, 3, 2, 1], [1, 0, 1, 2, 0, 3, 1, 0, 0, 2]],
  ['es', [2, 1, 3, 2, 1, 2, 4, 1, 0, 2], [0, 1, 0, 1, 2, 1, 0, 0, 3, 4]],
  ['co', [3, 2, 4, 1, 3, 2, 5, 2, 3, 1], [0, 0, 0, 1, 0, 1, 0, 2, 0, 1]],
  ['jp', [1, 0, 2, 1, 2, 1, 0, 2, 1, 1], [0, 0, 1, 0, 0, 1, 0, 0, 0, 1]],
  ['no', [0, 1, 0, 2, 1, 0, 1, 3, 0, 1], [3, 2, 4, 1, 2, 3, 0, 0, 1, 3]],
  ['us', [0, 2, 3, 4, 1, 5, 1, 2, 0, 3], [3, 1, 0, 0, 4, 0, 2, 0, 1, 1]],
  ['cn', [2, 1, 1, 0, 2, 1, 3, 1, 2, 0], [0, 0, 1, 0, 0, 1, 0, 0, 0, 1]],
];
const roles = [
  ['Klatrer', 0.87, 0.82, 0.90], ['Sprinter', 1.08, 1.13, 1.17],
  ['Puncheur', 0.98, 1.01, 1.03], ['Enkeltstart', 0.94, 0.88, 1.02],
  ['Brosten', 1.03, 1.07, 1.12], ['Allrounder', 0.98, 0.97, 0.99],
];
const kits = [
  ['#152e45', '#e7e5d8', '#e86655', 'NORD', 'bands'],
  ['#a12c3c', '#ecdfbd', '#254a58', 'VELO', 'diagonal'],
  ['#126158', '#dfedca', '#e4a95c', 'PELTON', 'split'],
  ['#29283c', '#e9b957', '#bce2e5', 'CIME', 'diagonal'],
  ['#275491', '#eaf3f3', '#f96949', 'MERIDIAN', 'bands'],
  ['#482d55', '#d8d1eb', '#8ce0cb', 'REL AIS', 'split'],
  ['#ebbc20', '#d9ac16', '#20212a', 'TOUR', 'leader'],
  ['#16864c', '#f1f3e8', '#0a513b', 'TOUR', 'points'],
  ['#f3eddf', '#f3eddf', '#c7223c', 'TOUR', 'mountains'],
  ['#f4f1e9', '#ddd6cd', '#2447a0', 'CHAMPION', 'champion'],
];

function rider(nation, nationIndex, index) {
  const [country, skinOrder, hairOrder] = nation;
  const [role, width, jaw, shoulders] = roles[(index + nationIndex * 3) % roles.length];
  const kitIndex = index === 9 && nationIndex < 4 ? 6 + nationIndex : (index + nationIndex * 2) % 6;
  const [primary, secondary, accent, sponsor, pattern] = kits[kitIndex];
  const seed = index * 17 + nationIndex * 11;
  const age = 19 + (seed % 19);
  return {
    id: 'study-' + country + '-' + String(index + 1).padStart(2, '0'),
    country,
    role,
    age,
    skin: skin[skinOrder[index]],
    hair: hair[hairOrder[index]],
    faceWidth: width + (index - 4.5) * 0.011,
    faceLength: 0.94 + (seed % 13) * 0.01,
    jaw: jaw + (seed % 7 - 3) * 0.035,
    nose: 0.76 + (seed % 7) * 0.08,
    eye: 0.84 + (seed % 6) * 0.045,
    eyeHeight: 0.018 + (seed % 5) * 0.0025,
    brow: (seed % 7 - 3) * 0.08,
    shoulders,
    gear: seed % 4 === 0 || seed % 4 === 1 ? 'cap' : 'helmet',
    gearStyle: seed % 3,
    glasses: seed % 5 < 2,
    beard: seed % 5 < 3 ? 0 : (seed % 2 + 1),
    ageMark: Math.max(0, (age - 25) / 12),
    kit: { primary, secondary, accent, sponsor, pattern },
  };
}

export function makeStudy() {
  return nations.flatMap((nation, nationIndex) =>
    Array.from({ length: 10 }, (_, index) => rider(nation, nationIndex, index)));
}
