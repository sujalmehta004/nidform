// Bikram Sambat (BS) <-> Gregorian (AD) date conversion + Romanized Nepali helper

(function () {
  // Exact BS month lengths for BS 2000 to BS 2090 (reference anchor: 2000-01-01 BS == 1943-04-14 AD)
  const BS_MONTHS = {
    2000: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2001: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2002: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2003: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2004: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2005: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2006: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2007: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2008: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
    2009: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2010: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2011: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2012: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
    2013: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2014: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2015: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2016: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
    2017: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2018: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2019: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2020: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2021: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2022: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2023: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2024: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2025: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2026: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2027: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2028: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2029: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
    2030: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2031: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2032: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2033: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2034: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2035: [30, 32, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
    2036: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2037: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2038: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2039: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
    2040: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2041: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2042: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2043: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
    2044: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2045: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2046: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2047: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2048: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2049: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2050: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2051: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2052: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2053: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2054: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2055: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2056: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
    2057: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2058: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2059: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2060: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2061: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2062: [30, 32, 31, 32, 31, 31, 29, 30, 29, 30, 29, 31],
    2063: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2064: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2065: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2066: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 29, 31],
    2067: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2068: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2069: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2070: [31, 31, 31, 32, 31, 31, 29, 30, 30, 29, 30, 30],
    2071: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2072: [31, 32, 31, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2073: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2074: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2075: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2076: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2077: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2078: [31, 31, 31, 32, 31, 31, 30, 29, 30, 29, 30, 30],
    2079: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2080: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 30],
    2081: [31, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2082: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2083: [31, 31, 32, 31, 32, 30, 30, 29, 30, 29, 30, 30],
    2084: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2085: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2086: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30],
    2087: [31, 31, 32, 32, 31, 30, 30, 29, 30, 29, 30, 30],
    2088: [31, 32, 31, 32, 31, 30, 30, 30, 29, 29, 30, 31],
    2089: [30, 32, 31, 32, 31, 30, 30, 30, 29, 30, 29, 31],
    2090: [31, 31, 32, 31, 31, 31, 30, 29, 30, 29, 30, 30]
  };

  // UTC anchor: 2000-01-01 BS = 1943-04-14 AD
  const ANCHOR_AD_MS = Date.UTC(1943, 3, 14);
  const MS_PER_DAY = 86400000;

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function toAsciiDigits(str) {
    const dev = '०१२३४५६७८९';
    return String(str).replace(/[०-९]/g, (ch) => String(dev.indexOf(ch)));
  }

  function toDevanagariDigits(str) {
    const dev = '०१२३४५६७८९';
    return String(str).replace(/[0-9]/g, (d) => dev[Number(d)]);
  }

  function adToBs(adDateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(adDateStr)) return '';
    const [y, m, d] = adDateStr.split('-').map(Number);
    const targetMs = Date.UTC(y, m - 1, d);
    let diffDays = Math.round((targetMs - ANCHOR_AD_MS) / MS_PER_DAY);
    if (diffDays < 0) return '';

    for (let bsYear = 2000; bsYear <= 2090; bsYear++) {
      const months = BS_MONTHS[bsYear];
      for (let bsMonth = 0; bsMonth < 12; bsMonth++) {
        const daysInMonth = months[bsMonth];
        if (diffDays < daysInMonth) {
          return `${bsYear}-${pad(bsMonth + 1)}-${pad(diffDays + 1)}`;
        }
        diffDays -= daysInMonth;
      }
    }
    return '';
  }

  function bsToAd(bsDateStr) {
    const clean = toAsciiDigits(bsDateStr).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
    const [bsYear, bsMonth, bsDay] = clean.split('-').map(Number);
    const months = BS_MONTHS[bsYear];
    if (!months || bsMonth < 1 || bsMonth > 12) return '';
    if (bsDay < 1 || bsDay > months[bsMonth - 1]) return '';

    let totalDays = 0;
    for (let y = 2000; y < bsYear; y++) {
      totalDays += BS_MONTHS[y].reduce((a, b) => a + b, 0);
    }
    for (let m = 0; m < bsMonth - 1; m++) {
      totalDays += months[m];
    }
    totalDays += bsDay - 1;

    const adDate = new Date(ANCHOR_AD_MS + totalDays * MS_PER_DAY);
    return `${adDate.getUTCFullYear()}-${pad(adDate.getUTCMonth() + 1)}-${pad(adDate.getUTCDate())}`;
  }

  // Lightweight Romanized Nepali -> Devanagari converter
  const QUICK_WORDS = {
    ram: 'राम',
    sita: 'सिता',
    gita: 'गिता',
    hari: 'हरि',
    shyam: 'श्याम',
    krishna: 'कृष्ण',
    bikash: 'बिकाश',
    prakash: 'प्रकाश',
    sujal: 'सुजल',
    mehta: 'मेहता',
    thapa: 'थापा',
    sharma: 'शर्मा',
    adhikari: 'अधिकारी',
    karki: 'कार्की',
    basnet: 'बस्नेत',
    gurung: 'गुरुङ',
    tamang: 'तामाङ',
    magar: 'मगर',
    shrestha: 'श्रेष्ठ',
    maharjan: 'महर्जन',
    bahadur: 'बहादुर',
    kumari: 'कुमारी',
    prasad: 'प्रसाद',
    devi: 'देवी',
    maya: 'माया',
    nepali: 'नेपाली',
    nepal: 'नेपाल',
    kathmandu: 'काठमाडौं',
    lalitpur: 'ललितपुर',
    bhaktapur: 'भक्तपुर',
    pokhara: 'पोखरा',
    biratnagar: 'विराटनगर',
    dharan: 'धरान',
    itahari: 'इटहरी',
    bharatpur: 'भरतपुर',
    hetauda: 'हेटौंडा',
    butwal: 'बुटवल',
    nepalgunj: 'नेपालगञ्ज',
    dhangadhi: 'धनगढी',
    janakpur: 'जनकपुर',
    birgunj: 'वीरगञ्ज',
    baneshwor: 'बानेश्वर',
    kalanki: 'कलंकी',
    koteshwor: 'कोटेश्वर',
    patan: 'पाटन'
  };

  const CONSONANTS = [
    ['chh', 'छ'], ['ksh', 'क्ष'], ['gyn', 'ज्ञ'],
    ['kh', 'ख'], ['gh', 'घ'], ['ng', 'ङ'],
    ['ch', 'च'], ['jh', 'झ'], ['yn', 'ञ'],
    ['Th', 'ठ'], ['Dh', 'ढ'], ['th', 'थ'], ['dh', 'ध'],
    ['ph', 'फ'], ['bh', 'भ'], ['sh', 'श'], ['Sh', 'ष'],
    ['k', 'क'], ['g', 'ग'], ['c', 'च'], ['j', 'ज'],
    ['T', 'ट'], ['D', 'ड'], ['N', 'ण'], ['t', 'त'], ['d', 'द'], ['n', 'न'],
    ['p', 'प'], ['f', 'फ'], ['b', 'ब'], ['m', 'म'],
    ['y', 'य'], ['r', 'र'], ['l', 'ल'], ['w', 'व'], ['v', 'व'],
    ['s', 'स'], ['h', 'ह'], ['q', 'क'], ['x', 'क्स'], ['z', 'ज']
  ];

  const VOWELS_INDEP = [
    ['aa', 'आ'], ['ai', 'ऐ'], ['au', 'औ'], ['ee', 'ई'], ['oo', 'ऊ'], ['ri', 'ऋ'],
    ['a', 'अ'], ['i', 'इ'], ['u', 'उ'], ['e', 'ए'], ['o', 'ओ'], ['A', 'आ'], ['I', 'ई'], ['U', 'ऊ']
  ];

  const MATRAS = [
    ['aa', 'ा'], ['ai', 'ै'], ['au', 'ौ'], ['ee', 'ी'], ['oo', 'ू'], ['ri', 'ृ'],
    ['a', ''], ['i', 'ि'], ['u', 'ु'], ['e', 'े'], ['o', 'ो'], ['A', 'ा'], ['I', 'ी'], ['U', 'ू']
  ];

  function transliterateWord(word) {
    if (!word) return word;
    // Skip if already contains Devanagari characters
    if (/[\u0900-\u097F]/.test(word)) return toDevanagariDigits(word);
    // Pure digits
    if (/^[0-9]+$/.test(word)) return toDevanagariDigits(word);

    const lower = word.toLowerCase();
    if (QUICK_WORDS[lower]) return QUICK_WORDS[lower];

    let out = '';
    let i = 0;
    while (i < word.length) {
      const rest = word.slice(i);

      if (/^[0-9]/.test(rest)) {
        out += toDevanagariDigits(rest[0]);
        i += 1;
        continue;
      }

      if (!/[a-zA-Z]/.test(rest[0])) {
        out += rest[0];
        i += 1;
        continue;
      }

      // Check consonant
      let matchedCons = null;
      for (const [rom, dev] of CONSONANTS) {
        if (rest.startsWith(rom) || rest.toLowerCase().startsWith(rom)) {
          matchedCons = [rom, dev];
          break;
        }
      }

      if (matchedCons) {
        out += matchedCons[1];
        i += matchedCons[0].length;
        const after = word.slice(i);

        // Check following vowel/matra
        let matchedMatra = null;
        for (const [vRom, vMatra] of MATRAS) {
          if (after.startsWith(vRom) || after.toLowerCase().startsWith(vRom)) {
            matchedMatra = [vRom, vMatra];
            break;
          }
        }

        if (matchedMatra) {
          out += matchedMatra[1];
          i += matchedMatra[0].length;
        } else if (after.length > 0 && /[a-zA-Z]/.test(after[0])) {
          // Consonant cluster -> halanta
          out += '्';
        }
        continue;
      }

      // Independent vowel
      let matchedVowel = null;
      for (const [vRom, vDev] of VOWELS_INDEP) {
        if (rest.startsWith(vRom) || rest.toLowerCase().startsWith(vRom)) {
          matchedVowel = [vRom, vDev];
          break;
        }
      }
      if (matchedVowel) {
        out += matchedVowel[1];
        i += matchedVowel[0].length;
      } else {
        out += rest[0];
        i += 1;
      }
    }
    return out;
  }

  function romanToNepali(text) {
    return text.replace(/[A-Za-z0-9]+/g, (token) => transliterateWord(token));
  }

  const BS_MONTH_NAMES_NP = [
    'वैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज',
    'कार्तिक', 'मंसिर', 'पुस', 'माघ', 'फागुन', 'चैत'
  ];

  function getBsMonthDays(bsYear, bsMonth) {
    const arr = BS_MONTHS[Number(bsYear)];
    if (!arr || bsMonth < 1 || bsMonth > 12) return 30;
    return arr[bsMonth - 1];
  }

  window.NepaliUtils = {
    adToBs,
    bsToAd,
    toAsciiDigits,
    toDevanagariDigits,
    romanToNepali,
    getBsMonthDays,
    BS_MONTH_NAMES_NP
  };
})();

