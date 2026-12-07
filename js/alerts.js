// Bank and card alert emails → transactions.
// Reads the plain text of one alert email and returns one row in the same shape the statement parsers use
// ({date, desc, amt, ref, acctHint, tags}), or null if the mail isn't a completed transaction
// (OTPs, "will be debited" reminders, declined payments and offers match no rule).
// Tuned on real HDFC Bank InstaAlerts and SBI Card alerts (2026 layouts). Other banks fall back to a generic reader.
'use strict';
const Alerts = (() => {
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const pad = n => String(n).padStart(2, '0');
  function day(s) {
    if (!s) return null;
    let m = s.match(/(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/);
    if (m) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(m[2])}-${pad(m[1])}`; }
    m = s.match(/(\d{1,2})[- ]([A-Za-z]{3})[a-z]*[- ,]*(\d{2,4})/);
    if (m && MON[m[2].toLowerCase()]) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(MON[m[2].toLowerCase()])}-${pad(m[1])}`; }
    return null;
  }
  const num = s => +String(s).replace(/,/g, '');
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  // "RACPC FARIDABAD-SBIN0011528" → "RACPC FARIDABAD", "ICICI BANK LIMITED/US0003081744" → "ICICI BANK LIMITED"
  const lenderName = s => clean(s).replace(/[-\/][A-Z]{4}0[A-Z0-9]{6}$/, '').replace(/\/\S*$/, '').trim();

  // Senders the alert search looks at. Kept broad; unknown layouts are simply skipped.
  const SENDERS = ['alerts@hdfcbank.bank.in', 'alerts@hdfcbank.net', 'nachautoemailer@hdfcbank.net', 'nachautoemailer@hdfcbank.bank.in',
    'onlinesbicard@sbicard.com', 'cbsalerts.sbi@alerts.sbi.co.in', 'cbsalerts.sbi@alerts.sbi.bank.in',
    'alerts@icicibank.com', 'credit_cards@icicibank.com', 'alerts@axisbank.com', 'alerts@kotak.com', 'transaction.alerts@idfcfirstbank.com', 'alerts@idfcfirstbank.com'];
  const query = months => `from:(${SENDERS.join(' OR ')}) newer_than:${months}m`;


  const VPA = (rest) => {
    rest = clean(rest);
    const vpa = (rest.match(/^\S+@\s?[A-Za-z]+/) || [''])[0].replace(/\s/g, '');
    const p = rest.match(/\(([^()]*)\)\s*$/);
    return { vpa, name: clean(p ? p[1] : rest.slice((rest.match(/^\S+@\s?[A-Za-z]+/) || [''])[0].length)) || vpa };
  };

  const RULES = [
    // HDFC UPI debit, both layouts:
    // "Rs.500.00 is debited from your account ending 2416 towards VPA x@ybl (GOVIND) on 05-12-26."
    // "Rs.87.00 has been debited from account 2416 to VPA paytmqr@ptys Pradeep Sharma on 07-03-26."
    { re: /Rs\.?\s?([\d,]+(?:\.\d+)?) (?:is|has been) debited from (?:your )?(?:HDFC Bank )?a(?:ccount|\/c) (?:ending |no\.? )?[X*x]*(\d{4}) (?:towards|to) VPA\s*([\s\S]{3,120}?)\s+on (\d{2}-\d{2}-\d{2,4})/i,
      f: (m, b) => { const v = VPA(m[3]); return { amt: -num(m[1]), acct: 'HDFC Bank ' + m[2], date: day(m[4]), ref: ref(b), desc: `UPI/DR/${ref(b) || ''}/${v.name}/${v.vpa}` }; } },
    // HDFC UPI credit: "Rs.439.00 is successfully credited to your account **2416 by VPA x@ybl (NAME) on 30-10-26."
    { re: /Rs\.?\s?([\d,]+(?:\.\d+)?) (?:is|has been) (?:successfully )?credited to (?:your )?(?:HDFC Bank )?a(?:ccount|\/c) (?:ending (?:in )?|no\.? )?[X*x]*(\d{4})(?:\s*by VPA\s*([\s\S]{3,120}?)\s+on (\d{2}-\d{2}-\d{2,4}))?/i,
      f: (m, b, d) => { const v = m[3] ? VPA(m[3]) : { name: 'UPI credit', vpa: '' }; return { amt: num(m[1]), acct: 'HDFC Bank ' + m[2], date: day(m[4]) || d, ref: ref(b), desc: `UPI/CR/${ref(b) || ''}/${v.name}/${v.vpa}` }; } },
    // NACH / auto-debit (EMIs): "Rs.13700.00 has been debited from HDFC Bank Account Number XXXX2416 towards RACPC FARIDABAD-SBIN0011528 with UMRN … on 05-Nov-2026."
    { re: /Rs\.?\s?([\d,]+(?:\.\d+)?) has been debited from HDFC Bank Account (?:Number|No\.?) [X*x]*(\d{4}) towards ([^\n]{2,80}?) with UMRN (\S+) on (\d{1,2}-[A-Za-z]{3}-\d{2,4})/i,
      f: m => ({ amt: -num(m[1]), acct: 'HDFC Bank ' + m[2], date: day(m[5]), ref: '', desc: `ACH D- ${clean(m[3])} UMRN ${m[4]}`, m: lenderName(m[3]), tags: 'emi' }) },
    // IMPS/NEFT out: "INR 20,000.00 has been debited from your account ending xx2416 on 05-10-26 and credited to the account ending xx6824 via IMPS."
    { re: /INR ([\d,]+(?:\.\d+)?) has been debited from your account ending [X*x]*(\d{4}) on (\d{2}-\d{2}-\d{2,4}) and credited to the account ending [X*x]*(\d{4}) via (\w+)/i,
      f: m => ({ amt: -num(m[1]), acct: 'HDFC Bank ' + m[2], date: day(m[3]), ref: '', desc: `${m[5].toUpperCase()}/DR/to A/c xx${m[4]}`, m: `Transfer to A/c xx${m[4]}` }) },
    // HDFC debit-card auto-pay: "Your NETFLIX bill, set up through E-mandate … paid using your HDFC Bank Debit Card ending 2506. … Amount: INR 499.00 Date: 28/10/2026"
    { re: /Your (.{2,40}?) bill, set up through E-?mandate[\s\S]{0,120}?paid using your (HDFC Bank) Debit Card ending (\d{4})[\s\S]{0,60}?Amount:\s*INR ([\d,]+(?:\.\d+)?)\s*Date:\s*(\d{2}\/\d{2}\/\d{4})/i,
      f: m => ({ amt: -num(m[4]), acct: 'HDFC Bank debit card ' + m[3], date: day(m[5]), ref: '', desc: `POS ${clean(m[1])} · autopay`, tags: 'subscription' }) },
    // SBI Card spend: "Rs.1,706.00 spent on your SBI Credit Card ending 9926 at Blinkit on 03/12/26."
    { re: /Rs\.?\s?([\d,]+(?:\.\d+)?) spent on your (SBI) Credit Card ending (\d{4}) at ([^\n]{2,60}?) on (\d{2}\/\d{2}\/\d{2,4})/i,
      f: m => ({ amt: -num(m[1]), acct: 'SBI Card ' + m[3], date: day(m[5]), ref: '', desc: `POS ${clean(m[4])}`, card: true }) },
    // SBI Card e-mandate: "Transaction of Rs.130.00 at GOOGLEPLAY against E-mandate … debited to your SBI Credit Card ending 9926 on 24-09-26."
    { re: /Transaction of Rs\.?\s?([\d,]+(?:\.\d+)?) at ([^\n]{2,60}?) against E-?mandate[\s\S]{0,160}?(?:debited|processed)[\s\S]{0,60}?ending (\d{4}) on (\d{2}-\d{2}-\d{2,4})/i,
      f: m => ({ amt: -num(m[1]), acct: 'SBI Card ' + m[3], date: day(m[4]), ref: '', desc: `POS ${clean(m[2])} · autopay`, card: true, tags: 'subscription' }) },
    // Generic card spend (ICICI/Axis/Kotak style): "INR 1,234.00 spent on/using … Card XX1234 at MERCHANT on 12-Nov-26"
    { re: /(?:INR|Rs\.?)\s?([\d,]+(?:\.\d+)?) (?:was )?spent (?:on|using) (?:your )?([A-Za-z]+) (?:Bank )?Credit Card (?:ending |no\.? )?[X*x]*(\d{4}) at ([^\n]{2,60}?) on (\d{1,2}[-\/ ][\w]{2,3}[-\/ ]\d{2,4})/i,
      f: m => ({ amt: -num(m[1]), acct: `${m[2]} Card ${m[3]}`, date: day(m[5]), ref: '', desc: `POS ${clean(m[4])}`, card: true }) },
  ];
  function ref(b) { return (b.match(/reference (?:no\.?|number(?: is)?)\s*:?\s*(\d{9,})/i) || [])[1] || ''; }

  // mail: {date:'YYYY-MM-DD', text}
  function parse(mail) {
    const b = String(mail.text || '').replace(/\r/g, '');
    for (const r of RULES) {
      const m = b.match(r.re);
      if (!m) continue;
      const o = r.f(m, b, mail.date);
      if (!o || !o.amt || !isFinite(o.amt)) return null;
      return { date: o.date || mail.date, desc: o.desc, m: o.m || '', amt: Math.round(o.amt * 100) / 100, bal: null, ref: o.ref || '', acctHint: o.acct, tags: o.tags || '', card: !!o.card };
    }
    return null;
  }

  return { parse, query, SENDERS };
})();
