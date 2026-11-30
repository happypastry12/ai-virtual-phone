// 查手机：AI 有时会把格式标签"日文化/繁体化"（如 [関注] [時間] [回復量]、#回復），
// 解析器只认简体标签，于是整块解析失败。这里只把「行首 [标签]」和「# 分区标题」里的
// 繁体/日文字形换回简体，正文内容一个字都不动。

const VARIANT_CHARS = "両亜伝価備價內兩円処剰労動區単収員單営団囲図圖圧塩変姫娯実寫対専專對帰広庫弾後復応悪愛態應戯戲戶戸択拡挙擬數斎時暱書會條楽構様標権機歓歡歩歴毎気済渋瀏瀬焼熱狀猟獲畫當癒発發県稱稲穏窓竜節簡籤粋粛糸紅組経絲絵継続網総線縦總缶聯聲聴聽脳臓舗芸荘蔵薬藥號蛍衛覇視覚覧観覽觀訂記訳証評話詳認語說説読論謡證譲讀讃豊貼賎賓賛賬贊躍軟転軽輯轉辺逓連進遅遊過選郵郷酔醤醸釈鉄鉛鉱銀銭鋪鋭鋼錄錬録鍋鎮長間関閣閱閲闘關険際隠隣雑雲電霊靜響頁頂預頭頻頼題額顔顕願類風飛飯飲餅餘駄駅駐騒験騰體髪鬱魚鳥麺黒黙點齢";
const SIMPLIFIED_CHARS = "两亚传价备价内两圆处剩劳动区单收员单营团围图图压盐变姬娱实写对专专对归广库弹后复应恶爱态应戏戏户户择扩举拟数斋时昵书会条乐构样标权机欢欢步历每气济涩浏濑烧热状猎获画当愈发发县称稻稳窗龙节简签粹肃丝红组经丝绘继续网总线纵总罐联声听听脑脏铺艺庄藏药药号萤卫霸视觉览观览观订记译证评话详认语说说读论谣证让读赞丰贴贱宾赞账赞跃软转轻辑转边递连进迟游过选邮乡醉酱酿释铁铅矿银钱铺锐钢录炼录锅镇长间关阁阅阅斗关险际隐邻杂云电灵静响页顶预头频赖题额颜显愿类风飞饭饮饼余驮驿驻骚验腾体发郁鱼鸟面黑默点龄";

const VARIANT_TO_SIMPLIFIED: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  const from = Array.from(VARIANT_CHARS);
  const to = Array.from(SIMPLIFIED_CHARS);
  from.forEach((char, index) => {
    if (to[index]) map[char] = to[index];
  });
  return map;
})();

function toSimplifiedLabel(label: string): string {
  let out = "";
  for (const char of label) out += VARIANT_TO_SIMPLIFIED[char] ?? char;
  return out;
}

// 行首 [标签]：标签不含引号/括号，长度有限，避免误伤 JSON 数组
const TAG_LINE = /^(\s*)\[([^\[\]"'{}\n]{1,16})\]/;
// 分区标题：#帖子 / ## 回复3 这类短标题
const HEADING_LINE = /^(\s*#{1,3}\s*)([^\s#][^\n]{0,15})$/;

export function normalizeBlockLabels(text: string): string {
  if (!text) return text;
  return text
    .split("\n")
    .map((line) => {
      const tag = line.match(TAG_LINE);
      if (tag) {
        const label = toSimplifiedLabel(tag[2]);
        return label === tag[2] ? line : `${tag[1]}[${label}]${line.slice(tag[0].length)}`;
      }
      const heading = line.match(HEADING_LINE);
      if (heading) {
        const title = toSimplifiedLabel(heading[2]);
        return title === heading[2] ? line : `${heading[1]}${title}`;
      }
      return line;
    })
    .join("\n");
}
