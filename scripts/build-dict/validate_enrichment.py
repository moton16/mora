"""Automated Quality-Control (QC) gate for Mora build-time enrichment JSON (`mora-enrich-v1`).

Validates:
  1. Strict Structured JSON Schema (`mora-enrich-v1`)
  2. Exact 1-to-1 projection compatibility with:
     - A1 `words.db` (`word_etymology_sa`, `words.pos_defs_json`, `word_examples`)
     - B2 `user.db.agent_word_overlays` (`additionalProperties=False`)
  3. Simplified Chinese purity (no Traditional Chinese leakage, no zero-width chars)
  4. Three-stage etymology chain length constraints & morpheme bounds
  5. Anti-hallucination anchor cross-check against real `etymology-db` + ECDICT anchors
  6. Example sentence rules: 7..22 English words, target word or legal inflection present,
     no mojibake/control chars, no Tom/Mary filler names, no low-value openers,
     CJK ratio sanity (0.9..3.6), proper capitalization & sentence-ending punctuation
  7. `--self-test` mode verifying 9/9 injected defect gates

Usage:
  python validate_enrichment.py --input sample_30_enriched.json --anchors sample_30_anchors.json --report qc_report.json
  python validate_enrichment.py --self-test
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from pathlib import Path
from typing import Any

SIMP_OVERLAP_EXCLUDE = set(
    "古另只叫可合员周品哈吗吓吴哀哑唯商啊团园围场块坚坠增声处备复够夹奇如学少尤局层属岩崇师帅常幕延建异强微惜想爱感慰户拉拍拒拔招拜拟拥择拨扰扩搁擦摘摸撑撤抚播击挡据挤换采接推掩控措拣损捣捡挥援摇搜搞搬搭携摄攒敌敛毙断无旧时显晋昼晕畅暂暑暖暗晒书会杀杂条来杨杰极构析标楼树机检栏权次欢欧残段毁毅母毕气氢汉汤沟温沧灭滋滑滚满渔漆演漫涨渐浆渗漠洁潜潮溃澄浇澈澜泽济营灯灵灾灿点炼烟烦烧热焦燃爷尔墙片牵特犹独获献环现产亩画当痛疯白益监盖盗盘尽目矫矿码砖确碍碎础祸礼禅种称积税稳穷窥窜窝竞笔节范筹简签帘米类粤粪精糖紧系纠红约级纯纸纷纺纽线组细织终绍经结绕绘给络绝统继绩绪续绳维绵绷绸综绿缀网绽绰缩纵总繁缪缴缆罚罢罗义习翼老考者聊职联聪声肃肠胀肾肿脑脚脱脸腾卧举舱舰艰色艺节英兹荆庄荷茎号虚虫蚀虾蜗蜡蝇蚕术街冲卫装补制裤袭覆见观规觅视览觉触言订计讯讨让训议记讲论访诀许诈诉诊词译试诗诚话详认该误说谁课调谈请诸诺谋谎谐谓谢谨识谱护誉谷竖岂丰猪贝贞负财贡贫货贩贪贯责贮贵买费贴贸贺资贾赁贼赈宾赏贤卖贱赋质账赌赖赚购赛赠赢赞赤赶赵趋跃践踪车轧轨轩转轮软轻载较辅辆辈辉辑输辐舆轿轰辞辨辩农边辽达迁选遗适迟迈遥邓郑邻医释里野金针铃铁铅银铜铭锁铺销锋错锡钱锦锅锻锹键钟镇镜锈鉴长门闭闪问闲间阅阉关阁阀阐辟防阴阵陆陈阶际随隐险难集双杂雏离雪云雾露灵静页顶顷项顺须顽顿顾颁预领颇颈频颗题额颜愿类风飞食饥饭饮饲饱饰饼养饵餐余馆首香马驯驰驱驳驻驶驾驼骇骑验惊驿骤骨高松斗闹郁鱼鲜鲤鲸鸣鸿鹅鹰黄齐齿龄龙龟党全军农决况冻净准减几凤凯别利创划刘则刚剥副剧劝务劳势励协压厌厉县参双变叶员哑"
    "吃响启咏单问图压块坚坛坝坞垒垫坏垄壮壳处复夺奋奖奥妇妈娇宁宝宠审宽宾寻导尝尴届岁冈岚岛岭峡岗币帐带帧帮干广庆应库庭废庞廉厢庙廊厨弃张弹归当录彻径从复德忆忧怀态怜总恋恳恶恼悄悦悲情闷惊惠惧惨惭惯惰愧虑庆凭宪懂懒戏扫抛拟"
    "托把投抗折择生正此"
)

STRICT_TRAD_CHARS = set(
    "為發經進對個這會學說國時後樣見開問點業產動實頭關電網專語義詞體設證標記單雙歷選處條區圖書寫讀聽類廣總數變轉連運適達過還邊錯難離題顯頁預風養馬默"
    "與東絲兩嚴喪豐臨麗舉麼烏樂喬習鄉買亂爭於虧雲亞親億僅從倉儀優償儲充黨蘭興軍農決況凍淨準減幾鳳凱創劃劉則剛剝劇勸務勞勢勵協壓厭厲縣"
    "參葉週響啟吳詠團園圍場塊堅壇壩塢墜墾壘墊增壞壟壯聲殼復夠奪奮獎奧妝婦媽嬌寧寶"
    "寵審寬賓尋導爾嘗尷層屆屬歲岡嵐島嶺嶽峽崗幣師帥帳帶幀幫幹慶應庫庭廢龐廉廂廟廊廚異棄張強彈歸當錄徹徑德憶"
    "憂懷態憐總戀懇惡惱悄悅悶驚懼慘慚慣惰愛愧慮憑憲懂應懶戲戶擴掃擔拋擬擁擇撥擾擯擱擦撐撤撫播擊擋"
    "據擠換採撿揮援搖搜搞攜攝攢敵斂斃斷無舊顯晉晝暈暢暫暑曇曬朦朧殺雜條來楊傑極構樓樹機檢欄權歡歐殘"
    "毀氣氫漢湯溝溫滄滅滋滑滾滿漁漆演漫漲漸漿滲漠潔潛潮潰澄澆澈瀾澤濟營燈靈災燦煉煙煩燒熱焦爺爾牆犧猶獨獲獻環現畝畫"
    "當疊痙癱癮蓋盜盤盡盧瞞矚矯礦碼磚確礙碎礎禍禮禪種稱積稅穩穀窮窺竄窩競筆節範籌簡簽簾粵糞緊糾紅約級純紙紛紡紐線組細織"
    "終紹結繞繪給絡絕統繼績緒續繩維綿繃綢綜綠綴綻綽縮縱繁繅繆繳纜罰罷羅羈翼聯聰肅腸脹腎腫腦腳脫臉騰臥舉艙艦艱"
    "藝芻蘋茲荊莊荷莖虛蟲蝕蝦蝸蠟蠅蠶術街衝衛裝補裏製複褲襲觀規覓視覽覺觸訂計訊討讓訓議記講論訪訣許詐訴診譯試詩誠話詳認該誤"
    "誰課調談請諸諾諏謀謊諧謂謝謹識護譽谷豎豈豬貝貞負財貢貧貨販貪貫責貯貴買貼貿賀資賈賃賊賑賓賞賢賣賤賦質賬賭賴賺購賽贈贏贊"
    "趕趙趨躍踐蹤車軋軌軒輪軟輕載較輔輛輩輝輯輸輻輿轎轟辭辯邊遼達遷遺適遲邁遙鄧鄭鄰醫釋裡針鈴鐵鉛銀銅銘鎖鋪銷鋒錯錫錢錦鍋鍛鍬"
    "鍵鐘鎮鏡鏽鑑鑒長門閉閃閒間閱閹閣閥闡闢陰陣陸陳階際隨隱險集雛霧靈靜頂頃項順須頑頓顧頒預領頗頸頻顆額顏願"
    "飛飢飯飲飼飽飾餅餌餐餘館馴馳驅駁駐駛駕駝駭騎驗驛驟髮鬆鬥鬧鬱魚鮮鯉鯨鳥鳴鴻鵝鷹黃齊齒齡龍龜"
) - SIMP_OVERLAP_EXCLUDE

KNOWN_SIMP_SAFE = set(
    "的了是在不有人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严首底液官德随病织充"
)
STRICT_TRAD_CHARS -= KNOWN_SIMP_SAFE


def _is_gb2312(ch: str) -> bool:
    try:
        ch.encode("gb2312")
        return True
    except UnicodeEncodeError:
        return False


STRICT_TRAD_CHARS = {ch for ch in STRICT_TRAD_CHARS if not _is_gb2312(ch)}

WORD_ID_RE = re.compile(r"^(b:[0-9]+|c:[0-9a-f]{12}|b:pending)$")
FILLER_NAME_RE = re.compile(
    r"\b(Tom|Mary|John|Jane|Bob|Alice|Mike|Sam|Jack|Jill|Peter|Paul|David|Lisa|Linda|Susan|Jim|Kate|Ben|Nick|Bill|Dan|Sue|Ann|Mark|Ken|Tony)\b"
)
LOW_VALUE_OPENER_RE = re.compile(
    r"^(Hello|Hi\b|Hey\b|How are you|Nice to meet|I love you|Good morning|Good night|Thank you very much\.)",
    re.I,
)
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\ufeff\u0000-\u0008\u000b\u000c\u000e-\u001f]")
EN_WORD_RE = re.compile(r"[A-Za-z]+(?:['’-][A-Za-z]+)*")

ALLOWED_GROUPS = {
    "polysemous_15",
    "multimorpheme_10",
    "example_gap_5",
    "example_gap",
    "polysemy_top",
    "core_etymology",
}
ALLOWED_CONFIDENCE = {"high", "medium", "low"}
ALLOWED_POS = {"n", "v", "vt", "vi", "adj", "a", "adv", "prep", "conj", "pron", "num", "art", "int", "aux"}

B2_ROOT_CHAIN_KEYS = {"roots", "evolution_logic", "modern_meaning_zh"}
B2_ROOT_ITEM_KEYS = {"morpheme", "origin_meaning"}
B2_EXAMPLE_KEYS = {"en_text", "zh_text", "scene"}


def has_trad_chars(text: str) -> list[str]:
    return sorted({ch for ch in text if ch in STRICT_TRAD_CHARS})


def collect_allowed_forms(word: str, exchange: str = "") -> set[str]:
    w = word.lower()
    forms = {w}
    if exchange:
        for seg in exchange.split("/"):
            if ":" in seg:
                _, form = seg.split(":", 1)
                form = form.strip().lower()
                if form:
                    forms.add(form)
    forms.update({w + "s", w + "es", w + "ed", w + "d", w + "ing", w + "er", w + "est", w + "ly"})
    if w.endswith("e"):
        forms.update({w[:-1] + "ing", w[:-1] + "ed", w[:-1] + "er", w[:-1] + "est"})
    if w.endswith("y") and len(w) > 2:
        forms.update({w[:-1] + "ies", w[:-1] + "ied", w[:-1] + "ier", w[:-1] + "iest", w[:-1] + "ily"})
    if len(w) >= 3 and w[-1] not in "aeiouywx":
        forms.update({w + w[-1] + "ed", w + w[-1] + "ing"})
    return forms


def project_to_b2_overlays(entry: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    wid = entry["word_id"]
    if wid == "b:pending":
        return out
    ec = entry["etymology_chain"]
    roots = [{"morpheme": m["part"], "origin_meaning": m["gloss_zh"]} for m in entry["morphemes"]]
    out.append({
        "word_id": wid,
        "kind": "root_chain",
        "rank_priority": 80 if entry["confidence"] == "high" else 50,
        "payload": {
            "roots": roots[:8],
            "evolution_logic": f"{ec['stage_origin']} → {ec['stage_literal']} → {ec['stage_modern']}"[:400],
            "modern_meaning_zh": ec["summary_zh"][:200],
        },
    })
    for ex in entry["examples"]:
        out.append({
            "word_id": wid,
            "kind": "example",
            "rank_priority": 85 if ex.get("is_primary") else 60,
            "payload": {
                "en_text": ex["en_text"][:500],
                "zh_text": ex["zh_text"][:500],
                "scene": ex.get("scene", "kaoyan_reading")[:64],
            },
        })
    return out


def project_to_a1_words_db(entry: dict[str, Any]) -> dict[str, Any]:
    ec = entry["etymology_chain"]
    return {
        "words.pos_defs_json_patch": [
            {"pos": s["pos"], "zh": s["zh"], "is_key": bool(s["is_key"])}
            for s in entry["key_senses"]
        ],
        "word_etymology_sa": {
            "origin_lang": ec["origin_lang"],
            "morphemes_json": [{"part": m["part"], "gloss_zh": m["gloss_zh"]} for m in entry["morphemes"]],
            "etymology_chain_json": {
                "stage_origin": ec["stage_origin"],
                "stage_literal": ec["stage_literal"],
                "stage_modern": ec["stage_modern"],
                "summary_zh": ec["summary_zh"],
                "confidence": entry["confidence"],
                "anchor_used": ec["anchor_used"],
            },
            "source": "agent",
            "license_tag": entry["license_tag"],
        },
        "word_examples": [
            {
                "en_text": ex["en_text"],
                "zh_text": ex["zh_text"],
                "sense_pos": ex["sense_pos"],
                "is_primary": 1 if ex.get("is_primary") else 0,
                "source": "agent",
                "license_tag": entry["license_tag"],
            }
            for ex in entry["examples"]
        ],
    }


def validate_entry(entry: dict[str, Any], anchor: dict[str, Any] | None, seen_sentences: set[str]) -> list[str]:
    errs: list[str] = []
    if not isinstance(entry, dict):
        return ["entry is not a JSON object"]

    req = ["word", "word_id", "group", "confidence", "license_tag", "morphemes", "etymology_chain", "key_senses", "examples"]
    for k in req:
        if k not in entry:
            errs.append(f"missing required field: {k}")
    if errs:
        return errs

    word = str(entry["word"]).strip().lower()
    if not re.match(r"^[a-z][a-z\-'.]*$", word):
        errs.append(f"invalid headword format: {entry['word']!r}")

    wid = str(entry["word_id"])
    if not WORD_ID_RE.match(wid):
        errs.append(f"invalid word_id format: {wid!r}")

    if entry["group"] not in ALLOWED_GROUPS:
        errs.append(f"invalid group: {entry['group']!r}")

    conf = entry["confidence"]
    if conf not in ALLOWED_CONFIDENCE:
        errs.append(f"invalid confidence: {conf!r}")

    if entry["license_tag"] not in ("MORA-AI", "agent-generated"):
        errs.append(f"invalid license_tag: {entry['license_tag']!r}")

    morphs = entry["morphemes"]
    if not isinstance(morphs, list) or not (1 <= len(morphs) <= 8):
        errs.append("morphemes must be a list of 1..8 items")
    else:
        for i, m in enumerate(morphs):
            if not isinstance(m, dict) or set(m.keys()) != {"part", "gloss_zh"}:
                errs.append(f"morphemes[{i}] must have exact keys {{part, gloss_zh}}")
                continue
            if not m["part"] or len(m["part"]) > 32:
                errs.append(f"morphemes[{i}].part out of range")
            if not m["gloss_zh"] or len(m["gloss_zh"]) > 100:
                errs.append(f"morphemes[{i}].gloss_zh out of range")
            tr = has_trad_chars(m["gloss_zh"])
            if tr:
                errs.append(f"morphemes[{i}].gloss_zh has Traditional Chinese chars: {tr}")

    ec = entry["etymology_chain"]
    ec_req = {"stage_origin", "stage_literal", "stage_modern", "summary_zh", "origin_lang", "anchor_used"}
    if not isinstance(ec, dict) or not ec_req.issubset(ec.keys()):
        errs.append(f"etymology_chain missing required keys: {sorted(ec_req - set(ec.keys() if isinstance(ec, dict) else []))}")
    else:
        for fld, lo, hi in [
            ("stage_origin", 4, 80),
            ("stage_literal", 4, 70),
            ("stage_modern", 4, 90),
            ("summary_zh", 15, 160),
            ("origin_lang", 2, 40),
        ]:
            val = ec[fld]
            if not isinstance(val, str) or not (lo <= len(val) <= hi):
                errs.append(f"etymology_chain.{fld} len must be {lo}..{hi}, got {len(val) if isinstance(val, str) else 'non-str'}")
            else:
                if ZERO_WIDTH_RE.search(val):
                    errs.append(f"etymology_chain.{fld} contains zero-width/control char")
                tr = has_trad_chars(val)
                if tr:
                    errs.append(f"etymology_chain.{fld} has Traditional Chinese chars: {tr}")

        anchor_used = str(ec["anchor_used"]).strip()
        if conf == "high" and not anchor_used:
            errs.append("confidence='high' requires non-empty anchor_used")
        if anchor is not None:
            if anchor.get("etymology_db_edge_count", 0) == 0 and conf == "high":
                errs.append("no etymology-db anchor available; confidence cannot be 'high'")
            if anchor_used:
                gt_blob = " ".join(
                    [e["related_term"].lower() + " " + e["related_lang"].lower() for e in anchor.get("etymology_db_edges", [])]
                    + [anchor.get("ecdict_definition_en", "").lower(), anchor.get("raw_etymology_en", "").lower()]
                )

                def norm_ascii(s: str) -> str:
                    rep = str.maketrans("āēīōūăĕĭŏŭĀĒĪŌŪ", "aeiouaeiouAEIOU")
                    return s.translate(rep).lower()

                gt_norm = norm_ascii(gt_blob)
                toks = [norm_ascii(t) for t in re.findall(r"[A-Za-zāēīōūăĕĭŏŭ*'-]{3,}", anchor_used)]
                ignore = {"from", "with", "and", "the", "latin", "french", "middle", "old", "english", "proto", "greek", "medieval", "germanic", "vulgar", "indo", "european", "root", "prefix", "suffix", "meaning", "literally"}
                check_toks = [t.strip("*-'") for t in toks if t.strip("*-'") not in ignore and len(t.strip("*-'")) >= 3]
                if check_toks and not any(t in gt_norm for t in check_toks):
                    errs.append(f"anchor_used tokens {check_toks[:5]} not found in real anchor blob (possible hallucination)")

    senses = entry["key_senses"]
    if not isinstance(senses, list) or not (1 <= len(senses) <= 6):
        errs.append("key_senses must be a list of 1..6 items")
    else:
        has_key_true = False
        for i, s in enumerate(senses):
            if not isinstance(s, dict) or not {"pos", "zh", "is_key"}.issubset(s.keys()):
                errs.append(f"key_senses[{i}] missing pos/zh/is_key")
                continue
            if s["pos"] not in ALLOWED_POS:
                errs.append(f"key_senses[{i}].pos invalid: {s['pos']!r}")
            if not isinstance(s["is_key"], bool):
                errs.append(f"key_senses[{i}].is_key must be bool")
            elif s["is_key"]:
                has_key_true = True
            tr = has_trad_chars(s["zh"])
            if tr:
                errs.append(f"key_senses[{i}].zh has Traditional Chinese chars: {tr}")
        if not has_key_true:
            errs.append("at least one sense in key_senses must have is_key=true")

    examples = entry["examples"]
    if not isinstance(examples, list) or not (1 <= len(examples) <= 3):
        errs.append("examples must be a list of 1..3 items")
    else:
        exchange = anchor.get("ecdict_exchange", "") if anchor else ""
        allowed_forms = collect_allowed_forms(word, exchange)
        for i, ex in enumerate(examples):
            for k in ("en_text", "zh_text", "sense_pos"):
                if k not in ex or not isinstance(ex[k], str) or not ex[k].strip():
                    errs.append(f"examples[{i}] missing/empty {k}")
                    continue
            en = ex.get("en_text", "").strip()
            zh = ex.get("zh_text", "").strip()
            if not en or not zh:
                continue

            if ZERO_WIDTH_RE.search(en) or ZERO_WIDTH_RE.search(zh):
                errs.append(f"examples[{i}] contains zero-width or control chars")
            if en in seen_sentences:
                errs.append(f"examples[{i}] duplicate sentence: {en!r}")
            seen_sentences.add(en)

            bad_en = [ch for ch in en if ord(ch) > 127 and ch not in "’‘“”–—éÉ"]
            if bad_en:
                errs.append(f"examples[{i}].en_text contains unexpected non-ASCII chars: {bad_en}")
            if not en[0].isupper():
                errs.append(f"examples[{i}].en_text must start with uppercase letter")
            if en[-1] not in ".?":
                errs.append(f"examples[{i}].en_text must end with '.' or '?' (no '!' or missing punct)")

            tokens = EN_WORD_RE.findall(en)
            wc = len(tokens)
            if not (7 <= wc <= 22):
                errs.append(f"examples[{i}].en_text word count {wc} outside 7..22")

            flat_tokens = set()
            for t in tokens:
                tl = t.lower().replace("’", "'")
                flat_tokens.add(tl)
                for part in tl.split("-"):
                    flat_tokens.add(part)
            if not (flat_tokens & allowed_forms):
                has_dotted_match = "." in word and bool(
                    re.search(rf"(?<![A-Za-z]){re.escape(word)}(?![A-Za-z])", en, re.I)
                )
                if not has_dotted_match:
                    errs.append(f"examples[{i}].en_text missing target word {word!r}")

            m_name = FILLER_NAME_RE.search(en)
            if m_name:
                errs.append(f"examples[{i}].en_text contains forbidden filler name: {m_name.group(0)!r}")
            if LOW_VALUE_OPENER_RE.search(en):
                errs.append(f"examples[{i}].en_text has low-value opener")

            tr = has_trad_chars(zh)
            if tr:
                errs.append(f"examples[{i}].zh_text has Traditional Chinese chars: {tr}")
            cjk_cnt = len(CJK_RE.findall(zh))
            if cjk_cnt == 0:
                errs.append(f"examples[{i}].zh_text contains no CJK characters")
            else:
                ratio = cjk_cnt / max(wc, 1)
                if not (0.9 <= ratio <= 3.6):
                    errs.append(f"examples[{i}].zh_text CJK/en_wc ratio {ratio:.2f} outside 0.9..3.6")

            if ex.get("sense_pos") not in ALLOWED_POS:
                errs.append(f"examples[{i}].sense_pos invalid: {ex.get('sense_pos')!r}")

    if not errs:
        overlays = project_to_b2_overlays(entry)
        for ov in overlays:
            if not re.match(r"^(b:[0-9]+|c:[0-9a-f]{12})$", ov["word_id"]):
                errs.append(f"B2 projection invalid word_id: {ov['word_id']}")
            pl = ov["payload"]
            if ov["kind"] == "root_chain":
                if set(pl.keys()) != B2_ROOT_CHAIN_KEYS:
                    errs.append(f"B2 root_chain keys mismatch: {set(pl.keys())}")
                for r in pl["roots"]:
                    if set(r.keys()) != B2_ROOT_ITEM_KEYS:
                        errs.append(f"B2 root item keys mismatch: {set(r.keys())}")
            elif ov["kind"] == "example":
                if not set(pl.keys()).issubset(B2_EXAMPLE_KEYS) or not {"en_text", "zh_text"}.issubset(pl.keys()):
                    errs.append(f"B2 example keys mismatch: {set(pl.keys())}")

        a1 = project_to_a1_words_db(entry)
        if not a1["word_etymology_sa"]["morphemes_json"] or not a1["word_examples"]:
            errs.append("A1 projection produced empty morphemes or examples")

    return errs


def run_validation(data: dict[str, Any], anchors_list: list[dict[str, Any]] | None) -> dict[str, Any]:
    anchor_map = {a["word"]: a for a in anchors_list} if anchors_list else {}
    entries = data.get("entries", [])
    seen_sentences: set[str] = set()
    results = []
    passed = 0
    for e in entries:
        w = e.get("word", "<unknown>")
        errs = validate_entry(e, anchor_map.get(w), seen_sentences)
        ok = len(errs) == 0
        if ok:
            passed += 1
        results.append({"word": w, "group": e.get("group"), "word_id": e.get("word_id"), "ok": ok, "errors": errs})
    return {
        "schema_version": data.get("schema_version"),
        "total": len(entries),
        "passed": passed,
        "failed": len(entries) - passed,
        "pass_rate_pct": round(passed / max(len(entries), 1) * 100, 1),
        "b2_projected_overlays_count": sum(len(project_to_b2_overlays(e)) for e in entries if e.get("word_id") != "b:pending"),
        "pending_vocab_patch_words": [e["word"] for e in entries if e.get("word_id") == "b:pending"],
        "details": results,
    }


def run_self_test() -> int:
    good = {
        "word": "deposit",
        "word_id": "b:1393",
        "group": "polysemous_15",
        "confidence": "high",
        "license_tag": "MORA-AI",
        "morphemes": [{"part": "de-", "gloss_zh": "向下"}, {"part": "posit", "gloss_zh": "放置"}],
        "etymology_chain": {
            "origin_lang": "Latin",
            "anchor_used": "Latin dēpōnere (de- + ponere)",
            "stage_origin": "拉丁语 dēpōnere（de- 向下 + pōnere 放置）",
            "stage_literal": "把财物或物质向下安放、寄存到某处",
            "stage_modern": "金融义“存款/押金”，地质义“沉积/矿床”",
            "summary_zh": "源自拉丁语“向下放置”，从托付财物引申为存款、押金，并延伸至自然界物质沉积。",
        },
        "key_senses": [{"pos": "n", "zh": "押金；存款；矿床", "is_key": True}, {"pos": "vt", "zh": "存入；沉淀", "is_key": True}],
        "examples": [{
            "en_text": "Tenants must pay a refundable deposit before moving into the renovated apartment.",
            "zh_text": "租户在搬入翻新后的公寓前须缴纳一笔可退还的押金。",
            "sense_pos": "n",
            "scene": "kaoyan_reading",
            "is_primary": True,
        }],
    }
    anchor = {
        "word": "deposit",
        "ecdict_exchange": "p:deposited/d:deposited/i:depositing/3:deposits/s:deposits",
        "ecdict_definition_en": "n. the phenomenon of sediment or gravel accumulating",
        "etymology_db_edge_count": 3,
        "etymology_db_edges": [{"rel": "derived_from", "related_lang": "Latin", "related_term": "deponere"}],
    }
    tests = [
        ("baseline_valid", copy.deepcopy(good), anchor, True),
        ("trad_chinese_leak", lambda d: d["examples"][0].update({"zh_text": "租戶在搬入翻新後的公寓前須繳納一筆可退還的押金。"}), anchor, False),
        ("filler_name_tom", lambda d: d["examples"][0].update({"en_text": "Tom paid a refundable deposit before moving into the new apartment."}), anchor, False),
        ("too_short_5_words", lambda d: d["examples"][0].update({"en_text": "They paid a small deposit."}), anchor, False),
        ("missing_target_word", lambda d: d["examples"][0].update({"en_text": "Tenants must pay a refundable fee before moving into the apartment."}), anchor, False),
        ("exclamation_punct", lambda d: d["examples"][0].update({"en_text": "Tenants must pay a refundable deposit before moving into the apartment!"}), anchor, False),
        ("zero_width_char", lambda d: d["examples"][0].update({"zh_text": "租户在搬入\u200b翻新后的公寓前须缴纳一笔可退还的押金。"}), anchor, False),
        ("hallucinated_anchor", lambda d: d["etymology_chain"].update({"anchor_used": "Sanskrit kshatra (completely invented)"}), anchor, False),
        ("high_conf_no_edges", lambda d: d, {**anchor, "etymology_db_edge_count": 0}, False),
    ]
    all_ok = True
    for name, mut, anc, expect_ok in tests:
        obj = copy.deepcopy(good)
        if callable(mut):
            mut(obj)
        errs = validate_entry(obj, anc, set())
        actual_ok = len(errs) == 0
        status = "PASS" if actual_ok == expect_ok else "FAIL"
        if status == "FAIL":
            all_ok = False
        print(f"  [self-test] {status} | {name:22s} | expect={expect_ok} actual={actual_ok} | errs={errs}")
    return 0 if all_ok else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", type=Path)
    ap.add_argument("--anchors", type=Path)
    ap.add_argument("--report", type=Path)
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()

    if not args.input or not args.input.exists():
        print(f"Missing --input file: {args.input}", file=sys.stderr)
        return 2

    data = json.loads(args.input.read_text(encoding="utf-8"))
    anchors = json.loads(args.anchors.read_text(encoding="utf-8")) if args.anchors and args.anchors.exists() else None
    rep = run_validation(data, anchors)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"QC Gate Result: {rep['passed']}/{rep['total']} PASSED ({rep['pass_rate_pct']}%) | B2 overlays projected: {rep['b2_projected_overlays_count']}")
    for d in rep["details"]:
        if not d["ok"]:
            print(f"  FAIL [{d['word']}]: {d['errors']}")
    return 0 if rep["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
