// 学校の「週報」PDF（Excel から書き出した1週間の予定表）の右側にある「時間割」欄を読み取る。
// 欄は日ごと・学年ごとに 1〜6 限の「水1」「金4」「美化」「学活」などが並んでいる。
//  - 「水1」= その時限に、水曜日の1限の時間割を行う
//  - 「美化」「学活」「総木」など曜日つきでないもの = その名前の活動
//  - 空欄 = 授業なし
// PDF の文字の位置（pdf.js の getTextContent の結果）だけを使い、画面には依存しない。
// tests/weekly-report.test.mjs で単体テストしている。

const WR_DAYS = ['月', '火', '水', '木', '金', '土', '日'];

const wrNorm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').trim();

// pdf.js の textContent.items を {str, x, y, w, h}（y は上から）に直す
const weeklyReportItemsFromTextContent = (items, pageHeight) => (items || [])
  .filter(it => it && typeof it.str === 'string' && it.str.trim())
  .map(it => ({ str: it.str, x: it.transform[4], y: pageHeight - it.transform[5], w: it.width || 0, h: it.height || Math.abs(it.transform[3]) || 0 }));

// 「水1」→ { day: 2, period: 1 }、「美化」→ { text: '美化' }、空 → null
const parseWeeklyReportSlot = (raw) => {
  const s = wrNorm(raw);
  if (!s) return null;
  const m = s.match(/^([月火水木金土日])(?:曜)?([1-6])(?:限)?$/);
  if (m) return { day: WR_DAYS.indexOf(m[1]), period: Number(m[2]) };
  // 略記：「道」＝道徳
  if (s === '道') return { text: '道徳' };
  return { text: s };
};

const weeklyReportSlotLabel = (slot) => !slot ? '' : slot.text ? slot.text : `${WR_DAYS[slot.day]}${slot.period}`;

// 日の欄の文字から日課の種類を推定する（アプリの SCHEDULE_TYPES の id）
const weeklyReportScheduleType = (text) => {
  const s = wrNorm(text);
  if (/特別短縮|特短/.test(s)) return 'special';
  if (/短縮/.test(s)) return 'short';
  if (/集会日課/.test(s)) return 'assembly';
  if (/午前授業|午前日課/.test(s)) return 'morning_only';
  if (/テスト日課/.test(s)) return 'test';
  return null;
};

// 行事の文字を週案の行事欄の形にする。先頭の時刻（「15：10第4回職員会議」）は「15:10 第4回職員会議」にする
const weeklyReportEventText = (raw) => {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  const toHalf = (t) => t.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const m = s.match(/^([0-9０-９]{1,2})[:：]([0-9０-９]{2})\s*(?:[-〜~～ー]\s*([0-9０-９]{1,2})[:：]([0-9０-９]{2}))?\s*(.+)$/);
  if (!m) return s;
  const hm = (h, n) => `${toHalf(h).padStart(2, '0')}:${toHalf(n)}`;
  return `${hm(m[1], m[2])}${m[3] ? `-${hm(m[3], m[4])}` : ''} ${m[5].trim()}`;
};

// 日の欄の記載と時間割から日課の種類を決める。時間割欄が「テスト」ばかりの日はテスト日課
const weeklyReportDayType = (note, grades) => {
  const t = weeklyReportScheduleType(note);
  if (t) return t;
  const all = Object.values(grades || {}).flat();
  const tests = all.filter(x => x && x.text === 'テスト').length;
  return tests >= Math.max(2, all.filter(Boolean).length / 2) ? 'test' : null;
};
const weeklyReportRoutineHint = (note) => {
  const m = wrNorm(note).match(/([月火水木金])曜?日課/);
  return m ? WR_DAYS.indexOf(m[1]) : null;
};

const wrMedian = (arr) => { const a = [...arr].sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : 0; };
const wrPad = (n) => String(n).padStart(2, '0');

// 年度・開始日を見出しから読む。見つからなければ today（'YYYY-MM-DD'）にいちばん近い年にする
const weeklyReportYearFor = (month, day, allText, today) => {
  const t = wrNorm(allText);
  const reiwa = t.match(/令和(\d+|元)年度/);
  const seireki = t.match(/(20\d\d)年度/);
  let sy = reiwa ? 2018 + (reiwa[1] === '元' ? 1 : Number(reiwa[1])) : seireki ? Number(seireki[1]) : null;
  if (sy) return month >= 4 ? sy : sy + 1;
  const ty = Number((today || '').slice(0, 4)) || new Date().getFullYear();
  const base = today ? new Date(`${today}T00:00:00`) : new Date();
  let best = ty, bestDiff = Infinity;
  for (const y of [ty - 1, ty, ty + 1]) {
    const diff = Math.abs(new Date(y, month - 1, day) - base);
    if (diff < bestDiff) { bestDiff = diff; best = y; }
  }
  return best;
};

// 1ページ分の文字から週報の時間割を取り出す。
// 戻り値: { days: [{ date, dayIdx, weekdayOk, note, scheduleType, routineHint, grades: { '1': [slot×6], ... }, hasTimetable }], warnings: [] }
const parseWeeklyReportPage = (items, opts = {}) => {
  const its = items.map(it => ({ ...it, s: wrNorm(it.str), cx: it.x + it.w / 2 }));
  const warnings = [];

  // 1) 「1 2 3 4 5 6」と横に並んだ時限の見出しを探す（右側の時間割欄。いちばん右の並びを採る）
  const digitItems = its.filter(it => /^[1-6]$/.test(it.s));
  let header = null;
  for (const one of digitItems.filter(it => it.s === '1')) {
    const row = digitItems.filter(it => Math.abs(it.y - one.y) < 2 && it.x >= one.x - 1);
    const cols = [];
    for (let p = 1; p <= 6; p++) {
      const c = row.filter(it => it.s === String(p)).sort((a, b) => a.x - b.x)[0];
      if (!c) break;
      if (cols.length && c.cx <= cols[cols.length - 1]) break;
      cols.push(c.cx);
    }
    if (cols.length >= 4 && (!header || cols[0] > header.cols[0])) header = { y: one.y, cols };
  }
  if (!header) return { days: [], warnings: ['時間割欄の「1 2 3 4 5 6」の見出しが見つかりませんでした'] };
  const pitch = wrMedian(header.cols.slice(1).map((c, i) => c - header.cols[i]));
  while (header.cols.length < 6) header.cols.push(header.cols[header.cols.length - 1] + pitch);
  const colOf = (it) => {
    let best = -1, bd = Infinity;
    header.cols.forEach((c, i) => { const d = Math.abs(it.cx - c); if (d < bd) { bd = d; best = i; } });
    return bd <= pitch * 0.6 ? best : -1;
  };
  const tableLeft = header.cols[0] - pitch / 2;

  // 2) 日の見出し（「21」と「月」が同じ高さに並ぶ。時間割欄より左）
  const weekdayItems = its.filter(it => /^[月火水木金土日]$/.test(it.s));
  const anchors = its
    .filter(it => /^\d{1,2}$/.test(it.s) && Number(it.s) >= 1 && Number(it.s) <= 31 && it.cx < tableLeft - pitch && it.y > header.y + 2)
    .map(it => {
      const wd = weekdayItems.find(w => Math.abs(w.y - it.y) < 3 && w.x > it.x && w.x - (it.x + it.w) < 40);
      return wd ? { day: Number(it.s), wd: WR_DAYS.indexOf(wd.s), y: it.y, h: it.h || 10 } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.y - b.y);
  if (!anchors.length) return { days: [], warnings: ['日付（「21 月」など）の並びが見つかりませんでした'] };

  // 表の下端（「次週の予定」など）より下は読まない
  const footer = its.find(it => /^次週/.test(it.s) && it.y > anchors[0].y);
  const bottom = footer ? footer.y - 2 : Infinity;

  // 行事の欄の左端：「日直」の見出しの右（日・曜・日直・「集会日課」などの札より右）。
  // 見出しがなければ、日の欄の中の長い文字（行事）のいちばん左
  const noteRight = tableLeft - pitch * 1.5;
  const dutyHead = its.find(it => it.s === '日直' && it.y < anchors[0].y);
  const longLeft = Math.min(...its.filter(it => it.y > anchors[0].y - 12 && it.y < bottom && it.cx < noteRight && it.s.length >= 6).map(it => it.x));
  const eventLeft = dutyHead ? dutyHead.x + dutyHead.w + 1 : (Number.isFinite(longLeft) ? longLeft - 2 : Infinity);

  // 3) 日付：見出しの「週報12月21日(月)」（週報）や「1月行事予定表」（月報）から月を決め、日が戻ったら翌月にする。
  //    月報の隅の作成日（「2026年3月30日」）は見出しではないので使わない
  const allText = its.map(it => it.s).join(' ');
  const weekTitle = allText.match(/(\d{1,2})月(\d{1,2})日[(（][月火水木金土日][)）]/);
  const monthTitle = allText.match(/(\d{1,2})月(?:の)?(?:行事)?(?:予定|月報)/);
  const anyDate = allText.match(/(?<!年)(\d{1,2})月(\d{1,2})日/);
  const title = weekTitle || anyDate;
  let month = weekTitle ? Number(weekTitle[1]) : monthTitle ? Number(monthTitle[1]) : anyDate ? Number(anyDate[1]) : null;
  if (!month && opts.month) month = opts.month;
  if (!month) { warnings.push('見出しから月が読み取れませんでした'); return { days: [], warnings }; }
  const firstDay = weekTitle ? Number(weekTitle[2]) : (!monthTitle && anyDate) ? Number(anyDate[2]) : anchors[0].day;
  let year = weeklyReportYearFor(month, firstDay, allText, opts.today);
  const startMonth = month, startYear = year;
  let prevDay = firstDay;

  const days = [];
  anchors.forEach((a, ai) => {
    if (a.day < prevDay) { month++; if (month > 12) { month = 1; year++; } }
    prevDay = a.day;
    // 日の欄は日付の数字の高さから始まる（月報では前の日の最後の行が、次の日付のすぐ上にある）
    const topOf = (x) => x.y - Math.min(x.h * 0.5, 4.5);
    const top = Math.max(topOf(a), header.y + 2);
    const end = Math.min(ai + 1 < anchors.length ? topOf(anchors[ai + 1]) : Infinity, bottom);
    const inBand = (it) => it.y >= top && it.y < end;

    // 学年のラベル（時間割欄のすぐ左の「1」「2」「3」）と、同じ高さの各時限の文字
    const grades = {};
    its.filter(it => inBand(it) && /^[1-9]$/.test(it.s) && it.cx < tableLeft && it.cx >= tableLeft - pitch * 1.5)
      .sort((p, q) => p.y - q.y)
      .forEach(g => {
        const row = [null, null, null, null, null, null];
        its.filter(it => it !== g && Math.abs((it.y - it.h / 2) - (g.y - g.h / 2)) < Math.max(4, g.h * 0.8) && it.cx >= tableLeft)
          .forEach(it => { const c = colOf(it); if (c >= 0 && !row[c]) row[c] = parseWeeklyReportSlot(it.str); });
        if (!grades[g.s]) grades[g.s] = row;
      });

    const noteText = its.filter(it => inBand(it) && it.cx < tableLeft - pitch * 1.5).sort((p, q) => (p.y - q.y) || (p.x - q.x)).map(it => it.s).join('');
    // 行事：行事の欄（校内・校外）の文字を1つずつ候補にする。「水日課」「短縮日課」だけの文字は日課の情報なので除く
    const events = its
      .filter(it => inBand(it) && it.x >= eventLeft && it.cx < noteRight && !/^(?:[月火水木金土日]曜?日課|短縮(?:日課)?|集会日課|特別短縮(?:日課)?)+$/.test(it.s))
      .sort((p, q) => (Math.abs(p.y - q.y) < 3 ? p.x - q.x : p.y - q.y))
      .map(it => weeklyReportEventText(it.str))
      .filter(Boolean);
    const dt = new Date(year, month - 1, a.day);
    const dayIdx = (dt.getDay() + 6) % 7;
    days.push({
      date: `${year}-${wrPad(month)}-${wrPad(a.day)}`,
      dayIdx,
      weekdayOk: dayIdx === a.wd,
      note: noteText,
      scheduleType: weeklyReportDayType(noteText, grades),
      routineHint: weeklyReportRoutineHint(noteText),
      grades,
      hasTimetable: Object.values(grades).some(r => r.some(Boolean)),
      events,
    });
  });

  // 「次週の予定」：「12/28 （月） 日直を置かない日」の行
  const nextWeek = [];
  if (footer) {
    its.filter(it => it.y > footer.y && /^\d{1,2}\/\d{1,2}$/.test(it.s)).sort((p, q) => p.y - q.y).forEach(dItem => {
      const [m, d] = dItem.s.split('/').map(Number);
      if (m < 1 || m > 12 || d < 1 || d > 31) return;
      const text = its.filter(it => it !== dItem && Math.abs((it.y - it.h / 2) - (dItem.y - dItem.h / 2)) < 4 && it.x > dItem.x + dItem.w && !/^[(（][月火水木金土日][)）]$/.test(it.s))
        .sort((p, q) => p.x - q.x).map(it => it.str.trim()).join(' ');
      if (!text.trim()) return;
      const y = m < startMonth && startMonth - m > 6 ? startYear + 1 : (m > startMonth && m - startMonth > 6 ? startYear - 1 : startYear);
      nextWeek.push({ date: `${y}-${wrPad(m)}-${wrPad(d)}`, text: weeklyReportEventText(text) });
    });
  }
  if (days.some(d => !d.weekdayOk)) warnings.push('日付と曜日が合わない日があります。年度・月を確認してください');
  return { days, nextWeek, warnings };
};

// 複数ページ（複数週）をまとめる。pages: [{ items, height }]（items は pdf.js の textContent.items）
// 戻り値の events は行事の候補 [{ date, text, next }]（next: 「次週の予定」の欄から読んだもの）
const parseWeeklyReportPages = (pages, opts = {}) => {
  const days = [], warnings = [], events = [];
  const addEvent = (date, text, next) => { if (text && !events.some(e => e.date === date && e.text === text)) events.push({ date, text, next }); };
  pages.forEach((pg, i) => {
    const r = parseWeeklyReportPage(weeklyReportItemsFromTextContent(pg.items, pg.height), opts);
    r.warnings.forEach(w => warnings.push(pages.length > 1 ? `${i + 1}ページ目: ${w}` : w));
    r.days.forEach(d => { if (!days.some(x => x.date === d.date)) days.push(d); d.events.forEach(t => addEvent(d.date, t, false)); });
    (r.nextWeek || []).forEach(e => addEvent(e.date, e.text, true));
  });
  days.sort((a, b) => a.date.localeCompare(b.date));
  events.sort((a, b) => a.date.localeCompare(b.date));
  return { days, events, warnings };
};

// 「202社会」「22社会」「2-1国語」などの先頭の数字から学年を読む（なければ null）
const weeklyReportGradeOf = (subject) => {
  const m = wrNorm(subject).match(/^(\d)/);
  return m ? Number(m[1]) : null;
};

// 学年ごとの時間割から、この先生の各時限で行うコマを決める。
// subjectAt(dayIdx, period) は先生の基本時間割の教科名を返す関数。
// myGrade: 所属学年（学年のない教科・活動はこの学年の行を使う）。null なら自動
// 戻り値: 6時限分の { slot, grade } または null（授業なし）
const resolveWeeklyReportSlots = (grades, subjectAt, myGrade = null) => {
  const gradeKeys = Object.keys(grades || {}).sort();
  const result = [];
  for (let p = 0; p < 6; p++) {
    const cands = gradeKeys.map(g => ({ grade: Number(g), slot: grades[g][p] }));
    // その学年の行が指す時間割のコマが、同じ学年のクラスの授業ならそれ
    const strong = cands.find(c => c.slot && !c.slot.text && weeklyReportGradeOf(subjectAt(c.slot.day, c.slot.period)) === c.grade);
    if (strong) { result.push(strong); continue; }
    // 学年の決まらないもの（空き・道徳・活動など）
    const loose = cands.filter(c => !c.slot || c.slot.text || weeklyReportGradeOf(subjectAt(c.slot.day, c.slot.period)) === null);
    const pick = loose.find(c => c.grade === myGrade)
      || (loose.length && loose.every(c => weeklyReportSlotLabel(c.slot) === weeklyReportSlotLabel(loose[0].slot)) ? loose[0] : null)
      || (myGrade === null ? loose.find(c => c.slot) : null);
    result.push(pick && pick.slot ? pick : null);
  }
  return result;
};

// ===== 写真から：AIチャットに週報・月報の写真を読ませ、返ってきた JSON を PDF と同じ形にする =====
// 期待する形：
// {"days":[{"date":"YYYY-MM-DD","note":"水日課 集会日課","grades":{"1":["水1","水2","","","",""],...}}],
//  "events":[{"date":"YYYY-MM-DD","text":"15:10 職員会議"}]}
// 戻り値は parseWeeklyReportPages と同じ { days, events, warnings }。読めないときは Error を投げる
const weeklyReportFromAiText = (raw) => {
  let s = String(raw || '').trim();
  if (!s) throw new Error('AIチャットの返答を貼り付けてください');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('JSONデータが見つかりませんでした。AIの返答全体をそのまま貼り付けてください');
  let data;
  try { data = JSON.parse(s.slice(start, end + 1)); }
  catch (e) { throw new Error('データの形式を読み取れませんでした。AIに「JSON形式だけで出力して」と伝え直してください'); }
  const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(new Date(`${d}T00:00:00`).getTime());
  const warnings = [];
  const days = [];
  (Array.isArray(data.days) ? data.days : []).forEach(d => {
    if (!d || !isDate(d.date) || days.some(x => x.date === d.date)) return;
    const grades = {};
    Object.entries(d.grades && typeof d.grades === 'object' ? d.grades : {}).forEach(([g, row]) => {
      const gk = wrNorm(g).replace(/年$/, '');
      if (!/^[1-9]$/.test(gk) || !Array.isArray(row)) return;
      grades[gk] = [0, 1, 2, 3, 4, 5].map(i => parseWeeklyReportSlot(row[i] == null ? '' : String(row[i])));
    });
    const note = typeof d.note === 'string' ? d.note : '';
    const dt = new Date(`${d.date}T00:00:00`);
    days.push({
      date: d.date,
      dayIdx: (dt.getDay() + 6) % 7,
      weekdayOk: true,
      note,
      scheduleType: weeklyReportDayType(note, grades),
      routineHint: weeklyReportRoutineHint(note),
      grades,
      hasTimetable: Object.values(grades).some(r => r.some(Boolean)),
      events: [],
    });
  });
  const events = [];
  (Array.isArray(data.events) ? data.events : []).forEach(e => {
    if (!e || !isDate(e.date)) return;
    const text = weeklyReportEventText(e.text || e.title || '');
    if (text && !events.some(x => x.date === e.date && x.text === text)) events.push({ date: e.date, text, next: false });
  });
  days.sort((a, b) => a.date.localeCompare(b.date));
  events.sort((a, b) => a.date.localeCompare(b.date));
  if (!days.some(d => d.hasTimetable) && !events.length) throw new Error('取り込める時間割・行事がデータに含まれていませんでした');
  if (!days.some(d => d.hasTimetable)) warnings.push('時間割欄が読み取れていません。写真に時間割欄が写っているか確認してください');
  return { days, events, warnings };
};

// AIチャットに写真と一緒に渡すプロンプト。today は 'YYYY-MM-DD'
const weeklyReportAiPrompt = (today) => `この画像は日本の中学校の「週報」または「月行事予定表（月報）」です。表を読み取り、次のJSON形式だけを出力してください（説明文は不要です）。

{"days":[{"date":"YYYY-MM-DD","note":"日課の記載","grades":{"1":["水1","水2","水3","水4","水5",""],"2":[...],"3":[...]}}],"events":[{"date":"YYYY-MM-DD","text":"行事名"}]}

- days：表の右側の「時間割」欄。日ごと・学年ごとに、1〜6限のマスの文字をそのまま6個の配列で入れる
  - 「水1」「金4」のような曜日＋数字、「美化」「学活」「総木」「道」「テスト」「集会」などの文字は、書いてあるとおりに入れる
  - 空欄は "" にする。時間割欄が全部空の日（土日・休業日など）は入れなくてよい
- note：その日の欄に書かれている日課の記載（「水日課」「木曜日課」「集会日課」「短縮日課」「①②短縮」など）。なければ ""
- events：「校内行事」「校外行事」「次週の予定」の欄の行事・会議を、1つずつ日付つきで入れる。時刻があれば「15:10 職員会議」のように先頭に書く。日課の記載（「水日課」など）は入れない
- 今日は${today}です。年の記載がない場合は、学校の年度（4月〜翌3月）で最も自然な年にする。「令和8年度」は2026年4月〜2027年3月
- 判読できない文字は推測せず "" にする`;
