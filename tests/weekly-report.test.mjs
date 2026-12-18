import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './load.mjs';

const load = loadScripts(['weekly-report.js']);
const plain = (v) => JSON.parse(JSON.stringify(v));

// 実際の週報（A4縦・Excel から書き出し）と同じ配置で、文字の位置だけを再現した pdf.js の items を作る。
// y は上からの位置で指定し、pdf.js の形（下からの transform[5]）に直す
const H = 841.68;
const item = (str, x, y, w = 9.9, h = 6.6) => ({ str, transform: [h, 0, 0, h, x, H - y], width: w, height: h });
const COLS = [481.8, 495.3, 508.9, 522.5, 536.0, 549.6];
const day = (dd, wd, y, rows, extra = []) => [
  item(String(dd), 49.2, y, 9.8, 9.7), item(wd, 66.5, y, 9.7, 9.7),
  ...rows.flatMap((row, gi) => [
    item(String(gi + 1), 474.6, y - 1 + gi * 18, 3.5, 7.0),
    ...row.map((s, p) => s ? item(s, COLS[p], y - 1.2 + gi * 18 - (s.length === 2 && !/\d/.test(s) ? 0.6 : 0)) : null).filter(Boolean),
  ]),
  ...extra,
];
const same = (row) => [row, row, row];
const header = (title, year = '令和８年度') => [
  item(title, 128.1, 58.0, 161.2, 9.7), item(year, 53.2, 63.1, 55.7, 11.0), item('日直', 90.3, 109.0, 17.0, 8.5),
  ...['1', '2', '3', '4', '5', '6'].map((s, i) => item(s, 484.5 + i * 13.6, 109.0, 4.3, 8.5)),
];
const sample = () => [
  ...header('週報12月21日(月)～12月27日(日)'),
  ...day(21, '月', 127.4, same(['水1', '水2', '水3', '水4', '水5', '']), [item('水日課', 118.0, 127.3, 28.1, 9.4), item('15：10第４回職員会議', 152.3, 127.3, 140, 9.4), item('教育委員会連絡会（14：30）', 302.9, 127.4, 147.8, 9.7), item('当番A', 89.1, 127.4, 19.4, 9.7), item('面談', 118.1, 163.5, 72.9, 9.7), item('集会日課', 59.5, 157.9, 39.0, 9.7)]),
  ...day(22, '火', 199.5, [['木1', '木2', '木3', '木4', '木5', '総木'], ['木1', '木2', '木3', '木4', '木5', '学活'], ['木1', '木2', '木3', '木4', '木5', '総木']]),
  ...day(23, '水', 271.5, same(['金1', '金4', '美化', '学活', '', '']), [item('①②短', 56.7, 306.0, 32.9, 11), item('縮', 92.1, 306.0, 11, 11)]),
  ...day(24, '木', 343.5, same(['', '', '', '', '', ''])),
  item('次週の予定', 47.6, 631.5, 55.2, 11.0), item('12/28', 48.5, 649.9, 30, 12), item('（月）', 87.7, 650.0, 22.1, 11), item('閉庁日', 118.2, 649.5, 33.1, 11),
  item('1/1', 54.2, 722, 18.4, 12.2), item('（金）', 87.7, 722.0, 22.1, 11), item('元日', 118.2, 721.7, 22.1, 11), item('🌅', 147.6, 721.7, 11, 11),
];
const parse = (items, opts = { today: '2026-12-17' }) => plain(load('parseWeeklyReportPages')([{ items, height: H }], opts));

test('時間割欄の「水1」「美化」などを、日付・学年・時限ごとに読み取る', () => {
  const { days, warnings } = parse(sample());
  assert.deepEqual(warnings, []);
  assert.deepEqual(days.map(d => d.date), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
  assert.ok(days.every(d => d.weekdayOk));
  assert.deepEqual(days[0].grades['1'], [{ day: 2, period: 1 }, { day: 2, period: 2 }, { day: 2, period: 3 }, { day: 2, period: 4 }, { day: 2, period: 5 }, null]);
  assert.deepEqual(days[1].grades['2'][5], { text: '学活' });
  assert.deepEqual(days[1].grades['3'][5], { text: '総木' });
  assert.deepEqual(days[2].grades['3'], [{ day: 4, period: 1 }, { day: 4, period: 4 }, { text: '美化' }, { text: '学活' }, null, null]);
  assert.equal(days[3].hasTimetable, false);
});

test('日の欄の「集会日課」「①②短縮」から日課の種類を、「水日課」から曜日課を読む', () => {
  const { days } = parse(sample());
  assert.equal(days[0].scheduleType, 'assembly');
  assert.equal(days[0].routineHint, 2);
  assert.equal(days[1].scheduleType, null);
  assert.equal(days[2].scheduleType, 'short');
});

test('月をまたぐ週は日が戻ったところで翌月（1月なら翌年）にする', () => {
  const items = [
    ...header('週報12月28日(月)～1月3日(日)'),
    ...day(31, '木', 127.4, same(['月1', '', '', '', '', ''])),
    ...day(1, '金', 199.5, same(['火1', '', '', '', '', ''])),
  ];
  const { days, warnings } = parse(items);
  assert.deepEqual(days.map(d => d.date), ['2026-12-31', '2027-01-01']);
  assert.deepEqual(warnings, []);
});

test('年度の記載がなければ、今日にいちばん近い年にする', () => {
  const items = [...header('週報1月11日(月)～1月17日(日)', ''), ...day(11, '月', 127.4, same(['月1', '', '', '', '', '']))];
  assert.equal(parse(items, { today: '2026-12-17' }).days[0].date, '2027-01-11');
  assert.equal(parse(items, { today: '2027-03-01' }).days[0].date, '2027-01-11');
});

test('時間割の見出しがないPDFは、理由を返して何も読まない', () => {
  const { days, warnings } = parse([item('ただの文書', 100, 100, 50, 10)]);
  assert.equal(days.length, 0);
  assert.equal(warnings.length, 1);
});

test('全角の「水１」や「水曜1限」も読める', () => {
  const slot = load('parseWeeklyReportSlot');
  assert.deepEqual(plain(slot('水１')), { day: 2, period: 1 });
  assert.deepEqual(plain(slot('金曜4限')), { day: 4, period: 4 });
  assert.deepEqual(plain(slot(' 美化 ')), { text: '美化' });
  assert.equal(slot(''), null);
});

test('学年ごとに違う時間割は、そのコマのクラスの学年の行を使う', () => {
  const resolve = load('resolveWeeklyReportSlots');
  // 先生の基本時間割：金1=1年、金4=2年、水2=3年
  const tmpl = { '4-1': '11社会', '4-4': '21社会', '2-2': '31社会', '2-3': '道徳' };
  const at = (d, p) => tmpl[`${d}-${p}`] || '';
  const grades = {
    1: [{ day: 4, period: 1 }, { day: 4, period: 4 }, { text: '美化' }, { day: 2, period: 3 }, null, null],
    2: [{ day: 4, period: 4 }, { day: 4, period: 1 }, { text: '美化' }, { day: 2, period: 3 }, null, null],
    3: [{ day: 2, period: 2 }, { day: 4, period: 1 }, { text: '学活' }, { day: 2, period: 3 }, null, null],
  };
  const r = plain(resolve(grades, at, null));
  assert.deepEqual(r[0], { grade: 1, slot: { day: 4, period: 1 } }); // 1年の行の金1が1年のクラス
  assert.equal(r[1], null); // 2限：どの学年の行も、自分のその学年のクラスの授業を指していない
  assert.deepEqual(r[3], { grade: 1, slot: { day: 2, period: 3 } }); // 学年のない道徳はどの行も同じ
  assert.equal(r[4], null);
  // 3限は学年で活動が違う：所属学年を指定すればその行、指定がなければ最初の行
  assert.deepEqual(plain(resolve(grades, at, 3))[2], { grade: 3, slot: { text: '学活' } });
  assert.deepEqual(r[2], { grade: 1, slot: { text: '美化' } });
});

test('行事の欄（校内・校外）と「次週の予定」の行を、日付つきの候補にする', () => {
  const { events } = parse(sample());
  assert.deepEqual(events, [
    { date: '2026-12-21', text: '15:10 第４回職員会議', next: false },
    { date: '2026-12-21', text: '教育委員会連絡会（14：30）', next: false },
    { date: '2026-12-21', text: '面談', next: false },
    { date: '2026-12-28', text: '閉庁日', next: true },
    { date: '2027-01-01', text: '元日 🌅', next: true },
  ]);
});

test('行事の先頭の時刻は、週案の行事欄の「15:10 会議」の形にする', () => {
  const ev = load('weeklyReportEventText');
  assert.equal(ev('１３：００生徒指導研修'), '13:00 生徒指導研修');
  assert.equal(ev('9:00～10:30 校内研修'), '09:00-10:30 校内研修');
  assert.equal(ev('給食最終日'), '給食最終日');
});

test('月報（「1月行事予定表」・隅に作成日あり）も同じ配置なら読める。曜日課や短縮は行事欄から読む', () => {
  const items = [
    item('令和８年度　１月行事予定表', 120, 20, 150, 10), item('2026年3月30日', 480, 28, 40, 6),
    item('日直', 106.2, 38.0, 15.6, 7.8), item('校内行事', 183.4, 38.0, 31.2, 7.8),
    ...['1', '2', '3', '4', '5', '6'].map((s, i) => item(s, 445.4 + i * 14.3, 37.7, 3.4, 6.8)),
    item('19', 76, 470, 5.8, 5.9), item('火', 93, 470, 5.9, 5.9), item('木曜日課', 124.6, 470, 20, 5.9), item('短縮日課', 150, 470, 20, 5.9),
    item('15:35分掌部会', 124.6, 476.2, 40, 5.9), item('職員打ち合わせ（書面）', 124.6, 482.5, 50, 5.9),
    ...[0, 1, 2].flatMap(g => [item(String(g + 1), 434.6, 470.3 + g * 6.2, 3.4, 6.8), ...['火1', '火2', '火3', '火4', '火5', '火6'].map((s, p) => item(s, 441.9 + p * 14.3, 470.3 + g * 6.2, 10.3, 6.8))]),
    item('20', 76, 495, 5.8, 5.9), item('水', 93, 495, 5.9, 5.9), item('学年部会', 124.6, 495, 20, 5.9),
  ];
  const { days, events, warnings } = parse(items);
  assert.deepEqual(warnings, []);
  assert.deepEqual(days.map(d => d.date), ['2027-01-19', '2027-01-20']);
  assert.equal(days[0].scheduleType, 'short');
  assert.equal(days[0].routineHint, 3); // 行事欄は「木曜日課」（時間割欄は火曜）
  assert.deepEqual(days[0].grades['2'][5], { day: 1, period: 6 });
  assert.deepEqual(events.map(e => `${e.date} ${e.text}`), ['2027-01-19 15:35 分掌部会', '2027-01-19 職員打ち合わせ（書面）', '2027-01-20 学年部会']);
});

test('写真をAIチャットに読ませた返答（JSON）を、PDFと同じ形にする', () => {
  const reply = '読み取りました。\n```json\n' + JSON.stringify({
    days: [
      { date: '2026-12-21', note: '水日課 集会日課', grades: { '1': ['水1', '水2', '水3', '水4', '水5', ''], '2年': ['水1', '水2', '水3', '水4', '水5'], '3': ['水1', '水2', '水3', '水4', '水5', null] } },
      { date: '2026-12-23', note: '①②短縮', grades: { '1': ['金1', '金4', '美化', '学活', '', ''] } },
      { date: '2027-01-08', note: '', grades: { '1': ['テスト', 'テスト', 'テスト', 'テスト', 'テスト', ''], '3': ['金1', '金2', '金3', '金4', '道', ''] } },
      { date: 'あした', grades: {} },
    ],
    events: [{ date: '2026-12-21', text: '15：10第４回職員会議' }, { date: '2026-12-21', text: '15：10第４回職員会議' }, { date: '2026-12-22', title: '給食最終日' }, { date: '', text: 'x' }],
  }) + '\n```';
  const r = plain(load('weeklyReportFromAiText')(reply));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.days.map(d => [d.date, d.dayIdx, d.scheduleType, d.routineHint, d.hasTimetable]), [
    ['2026-12-21', 0, 'assembly', 2, true], ['2026-12-23', 2, 'short', null, true], ['2027-01-08', 4, 'test', null, true],
  ]);
  assert.deepEqual(r.days[0].grades['2'][5], null);
  assert.deepEqual(r.days[1].grades['1'][1], { day: 4, period: 4 });
  assert.deepEqual(r.days[2].grades['3'][4], { text: '道徳' });
  assert.deepEqual(r.events, [{ date: '2026-12-21', text: '15:10 第４回職員会議', next: false }, { date: '2026-12-22', text: '給食最終日', next: false }]);
});

test('AIの返答がJSONでないときは、どうすればよいかを返す', () => {
  const f = load('weeklyReportFromAiText');
  assert.throws(() => f(''), /貼り付けて/);
  assert.throws(() => f('すみません、読めませんでした'), /JSONデータが見つかりません/);
  assert.throws(() => f('{"days": [}'), /JSON形式だけで/);
  assert.throws(() => f('{"days": [], "events": []}'), /含まれていません/);
});
