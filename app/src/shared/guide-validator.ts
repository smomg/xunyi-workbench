// v2.3.9 暂时定版 校验器；由规范包维护，不要在别处再维护一份。
export const VALIDATE_PY = String.raw`#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""短剧资料包校验器 v2.3.9 暂时定版
用法: python3 validate.py 基线.md 第01集.md 第02集.md ...
文件角色按内容识别：有 Project 段为基线；无 Project 的共享段按资产补充包或分集越界处理；无共享段按分集处理（集号从 TMP_EP_00N 读）。
输出：错误 E（不合格，必须修）/ 警告 W（建议修），以及统计摘要。
"""
import os, re, sys, collections, math

def read_text(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return f.read()
    except UnicodeDecodeError:
        pass
    try:
        with open(path, encoding="gbk") as f:
            return f.read()
    except UnicodeDecodeError:
        raise ValueError("不是 UTF-8 / GBK 可解码文本") from None

FIELD = re.compile(r"^([a-z][a-z_0-9]*): ?(.*)$")
HEAD = re.compile(r"^### (TMP_[A-Z0-9_]+)$")
SECTION = re.compile(r"^## (.+)$")
CAMS = {"空镜","机位1 正面","机位2 左前","机位3 右前","机位4 左侧","机位5 右侧",
        "机位6 左后","机位7 右后","机位8 俯视","机位9 仰视"}
CAM_ANGLE_WORDS = {"平视","略俯","俯视","略仰","仰视","侧后方","越肩","主观视角"}
CAM_ANGLE_SYNONYMS = {"俯拍":"俯视","仰拍":"仰视","微俯":"略俯","高角度":"俯视","低角度":"仰视"}
CAM_MOVES = {"固定","横移","推进","后拉","手持","摇","升降","跟拍","变焦"}
CAM_MOVE_SYNONYMS = {"推近":"推进","拉远":"后拉","微推":"推进","缓慢推进":"推进","摇镜":"摇","缓缓推进":"推进","缓慢横移":"横移","轻微横移":"横移","轻微推进":"推进","轻微后拉":"后拉","缓慢后拉":"后拉","手持跟随":"跟拍","手持晃动":"手持","跟移":"跟拍","侧跟":"跟拍","后退跟随":"跟拍"}
REQUIRED = {
    "Project": ("name",),
    "Episodes": ("episode_number","title"),
    "Scripts": ("episode_biz_id","title","content"),
    "Characters": ("name","gender","age","identity","appearance","clothing","personality","visual_prompt"),
    "Scenes": ("name","location_type","description","fixed_elements","visual_prompt"),
    "Props": ("name","description","special_features","visual_prompt"),
    "SceneOccurrences": ("episode_biz_id","scene_number","time_of_day","interior_exterior"),
    "Shots": ("episode_biz_id","shot_number","shot_description","shot_size","camera_angle","camera_movement","character_action","duration"),
    "Prompts": ("owner_type","owner_biz_id","prompt_type","purpose","content"),
    "Relationships": ("relation_kind","source_biz_id","target_biz_id","relation_type"),
    "Issues": ("description","reason"),
}
ANGLE_DEFAULT = "人眼高度，正面平视，标准广角，画面水平"
SIX = ["外形 / 轮廓","尺寸 / 比例","材质 / 颜色","结构 / 部件","表面工艺 / 纹理","状态 / 使用痕迹"]
SECTION_PREFIX = {
    "Project": "TMP_PROJECT_", "Episodes": "TMP_EP_", "Scripts": "TMP_SCRIPT_",
    "Characters": "TMP_CHARACTER_", "Scenes": "TMP_SCENE_", "Props": "TMP_PROP_",
    "Prompts": "TMP_PROMPT_",
    "Relationships": "TMP_REL_", "Issues": "TMP_ISSUE_",
}
def section_ok(sec, oid):
    if sec == "SceneOccurrences": return re.match(r"TMP_EP\d+_OCC\d+", oid) is not None
    if sec == "Shots": return re.match(r"TMP_EP\d+_SH\d+", oid) is not None
    pre = SECTION_PREFIX.get(sec)
    return True if pre is None else oid.startswith(pre)
SECTION_LABELS = {"Project":"项目","Episodes":"集","Scripts":"剧本","Characters":"角色","Scenes":"场景","Props":"道具","SceneOccurrences":"场次","Shots":"镜头","Prompts":"提示词","Relationships":"关系","Issues":"Issue"}
def is_episode_object(o):
    return o.section in ("Scripts","SceneOccurrences","Shots") or (o.section == "Prompts" and (o.get("purpose","") or "") in SHOT_LEVEL_PURPOSES)
PHOTO_CATS = ("照片","相册","海报","奖状","屏幕","画像","合影")
NON_PHYSICAL_WORDS = ("文件","账号","记录","录音","密码","聊天")
PERSON_IMAGE_RE = re.compile(r"(屏幕|画面|显示)(.{0,20}?)(人像|人脸|人物影像|登记照|照片)")
PERSON_IMAGE_NEG_RE = re.compile(r"(?:不含|不包含|没有|未出现|不出现|不展示|未展示|并非|不是|不要|无人像|无照片|无人物图像|未显示|无法显示|不能显示|无法呈现|不能呈现|显示不出|无(?!法))")
PERSON_IMAGE_POSITIVE_RE = re.compile(r"(?:无法辨认|看不清|模糊|虚化)的?$")
def has_person_image(text):
    """载体文字是否正向描述人物图像；按关键词所在短句的局部修饰判断，否定不跨标点，模糊/虚化仍算人物图像。"""
    for m in PERSON_IMAGE_RE.finditer(text or ""):
        bridge = m.group(2)
        local = re.split(r"[，,。；;！!？?\n]", bridge)[-1].strip()
        if PERSON_IMAGE_NEG_RE.search(local):
            continue
        if PERSON_IMAGE_POSITIVE_RE.search(local):
            return True
        return True
    return False

REAL_PERSON_RISK_RE = re.compile(r"真人实拍|真人\s*[+＋]|实拍\s*[+＋]|真人(?:层|部分|素材)|半写实|写实数字人|写实\s*(?:向)?\s*(?:三维|3D)|(?:三维|3D)\s*写实|写实\s*CG|真人比例|真人皮肤|真人脸部|照片级写实|超写实")
def is_real_person_risk(visual_style):
    """R-56：真人实拍或看起来像真实人物的写实向三维 / 数字人 / CG 形式。"""
    return bool(REAL_PERSON_RISK_RE.search(visual_style or ""))

SHOT_SIZES = {"远景","大远景","全景","中全景","中景","中近景","近景","特写","大特写","空镜"}
RELATION_KINDS = {"character_relation","asset_reference","asset_variant","shot_character","shot_prop"}
ASSET_SECTIONS = ("Characters","Scenes","Props")
OWNER_TYPES = {"project","episode","character","scene","prop","shot"}
KNOWN_SECTIONS = {"Project","Episodes","Scripts","Characters","Scenes","Props","SceneOccurrences","Shots","Prompts","Relationships","Issues"}
EXPECTED_OWNER_TYPE = {"Project":"project","Episodes":"episode","Characters":"character","Scenes":"scene","Props":"prop","Shots":"shot"}
FIELD_TARGET_SECTIONS = {"episode_biz_id":"Episodes","scene_biz_id":"Scenes","scene_occurrence_biz_id":"SceneOccurrences"}
RELATION_TYPE_RULES = {"character_relation":("Characters","Characters"),"asset_reference":("Props","Characters"),"shot_character":("Shots","Characters"),"shot_prop":("Shots","Props")}
TIME_OF_DAY = {"日","夜"}
SHOT_LEVEL_PURPOSES = {"shot_image","shot_video"}
PROMPT_PURPOSES = {"anchor"} | SHOT_LEVEL_PURPOSES
IMAGE_PURPOSES = {"anchor","shot_image"}
INTERIOR_EXTERIOR = {"内","外"}
ISSUE_TYPES = {"visual_inference","missing_source","extra_role","conflict","other"}
VARIANT_CHAIN_RE = re.compile(r"由\s*(TMP_[A-Z0-9_]+)\s*变化(?:而来)?")
PENDING_RECORD_MARKERS = ("写入资产补充包","资产补充包另出","待资产补充包","待补充包","待后续补充包","本基线未定义")
PENDING_SUPPLEMENT_MARKERS = ("待资产补充包","待补充包","待后续补充包","本基线未定义")
VARIANT_BUILD_RE = re.compile(r"(?<![不未切勿])(?:新建|建)\s*(?:资产)?变体")
VARIANT_NEG_RE = re.compile(r"(?:无需|无须|不用|不作|不是|不|未|勿|切|非)\s*(?:新建|建|采用|按|设为|作为|算作|记作)?\s*(?:资产)?变体")
VARIANT_BUILD_TARGET_RE = re.compile(r"(?<![不未切勿])(?:新建|建)\s*(?:资产)?变体\s*(?:→|->|⇒|：|:|为|是)?\s*[\x60「『\[]?\s*(TMP_[A-Z0-9_]+_\d+)")
VARIANT_LABEL_TARGET_RE = re.compile(r"(?:资产)?变体\s*(?:为|是|即|见|：|:|→|->|⇒)\s*[\x60「『\[]?\s*(TMP_[A-Z0-9_]+_\d+)")
VARIANT_SEE_TARGET_RE = re.compile(r"见\s*(?:资产)?变体\s*(?:→|->|⇒|：|:)?\s*[\x60「『\[]?\s*(TMP_[A-Z0-9_]+_\d+)")
VARIANT_QUALIFIED_BUILD_RE = re.compile(r"(?<![不未切勿])(?:新建|建)\s*(?:Characters?|角色|Scenes?|场景|Props?|道具)\s*(?:→|->|⇒|：|:)?\s*[\x60「『\[]?\s*(TMP_[A-Z0-9_]+_\d+)\s*[（(【\[]\s*(?:资产)?变体")
VARIANT_EFFECTIVE_RE = re.compile(r"第\s*(\d+)\s*集\s*(?:起(?:开始)?|开始)\s*(?:使用|启用|沿用|起用)")
def variant_mention_text(s):
    return VARIANT_NEG_RE.sub("", s)
def has_variant_build_row(s):
    return bool(VARIANT_BUILD_RE.search(variant_mention_text(s)))
def variant_target_ids(s):
    cleaned = variant_mention_text(s)
    ids = []
    for rx in (VARIANT_BUILD_TARGET_RE, VARIANT_LABEL_TARGET_RE, VARIANT_SEE_TARGET_RE, VARIANT_QUALIFIED_BUILD_RE):
        for m in rx.finditer(cleaned):
            if m.group(1) not in ids:
                ids.append(m.group(1))
    return ids
def is_variant_inventory_row(s):
    cleaned = variant_mention_text(s)
    return bool(VARIANT_BUILD_RE.search(cleaned)) or ("资产变体" in cleaned and bool(BUILD_ITEM_RE.search(cleaned)))
def variant_effective_episode(notes):
    """R-53 变体生效集：notes 里只有唯一一个「第 N 集起使用」时返回 N；没有或多个不同 N 返回 None。"""
    ns = {int(m.group(1)) for m in VARIANT_EFFECTIVE_RE.finditer(notes or "") if int(m.group(1)) > 0}
    return ns.pop() if len(ns) == 1 else None
def safe_int(v):
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return None
def safe_float(v):
    try:
        x = float(str(v).strip())
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None
def is_unfilled_value(v):
    t = (v or "").strip()
    return (not t) or ("<" in t and ">" in t) or any(x in t for x in ("待定","待补","待填","占位","TBD","TODO"))

SPEAKER_ROLE_SUFFIXES = sorted(["母亲","妈妈","父亲","爸爸","太太","先生","女士","医生","护士","助理","老板","姐","哥哥","姐姐","妹妹","弟弟","哥","姨","叔","婶","师傅","工友","邻居","阿姨","大爷","大妈","叔叔","婶婶","老公","老婆","丈夫","妻子","儿子","女儿","同事","同学","领导","经理","主任","老乡"], key=len, reverse=True)
SPEAKER_ROLE_SUFFIX_RE = re.compile(r"(?:的)?(?:" + "|".join(re.escape(x) for x in SPEAKER_ROLE_SUFFIXES) + r")$")
def clean_speaker(sp):
    return re.sub(r"[*_\x60~【】「」『』<>《》\s]+", "", sp or "").strip()
def speaker_relation_base(sp):
    return SPEAKER_ROLE_SUFFIX_RE.sub("", sp or "").strip()
def normalize_name(raw):
    t = re.sub(r"[（(].*?[)）]", "", raw or "")
    return re.sub(r"\s+", "", t).strip()
def longest_name_hits(names, text):
    hits = [nm for nm in names if nm and nm in text]
    return [nm for nm in hits if not any(nm != other and nm in other for other in hits)]
class Obj:
    def __init__(self, oid, section, path):
        self.id, self.section, self.path = oid, section, path
        self.fields = collections.OrderedDict()
        self.duplicate_fields = []
    def get(self, k, d=None): return self.fields.get(k, d)
    def vp(self):
        v = self.fields.get("visual_prompt", "")
        return [x.strip() for x in v.split("\n") if x.strip()]

def parse(path):
    objs, sec, cur, last = [], "", None, None
    try:
        text = read_text(path)
    except Exception:
        return objs
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("# ID Index"):
            break
        m = SECTION.match(s)
        if m and not s.startswith("### "):
            sec = m.group(1).strip()
            if sec.startswith("Relationships"): sec = "Relationships"
            if sec == "镜头 Prompts": sec = "Prompts"
            cur, last = None, None
            continue
        m = HEAD.match(s)
        if m:
            cur = Obj(m.group(1), sec, path); objs.append(cur); last = None
            continue
        if cur is None:
            continue
        if s.startswith(">"):
            if last:
                cur.fields[last] += "\n" + s.lstrip("> ").rstrip()
            continue
        if not s:
            continue
        m = FIELD.match(s)
        if m:
            last = m.group(1)
            if last in cur.fields:
                cur.duplicate_fields.append(last)
            cur.fields[last] = m.group(2).strip()
        elif last:
            cur.fields[last] += "\n" + s
    return objs

def id_index(path):
    txt = read_text(path)
    if "# ID Index" not in txt: return None
    part = txt.split("# ID Index", 1)[1]
    part = re.split(r"\n---|\n# ", part, 1)[0]
    return set(re.findall(r"(TMP_[A-Z0-9_]+)", part))

def confirmation_line(notes, q):
    for ln in (notes or "").splitlines():
        s = ln.strip()
        if s.startswith(q + "｜") or s.startswith(q + "|"):
            return s
    return ""

def confirmation_part(line, label):
    for seg in re.split(r"[｜|]", line):
        s = seg.strip()
        if s.startswith(label + "：") or s.startswith(label + ":"):
            return s[len(label) + 1:].strip()
    return ""

def strip_option_code(raw):
    return re.sub(r"^[A-Za-z][0-9A-Za-z.、\s]*", "", raw or "").strip()

def normalize_choice_text(raw):
    t = strip_option_code(raw)
    return re.sub(r"[（(].*?[）)]", "", t).strip()

STYLE_FORM_TABLE = (
    ("三维动画", ("皮克斯","卡通 3D","卡通3D","国风 3D","国风3D","半写实","半写实数字人","写实数字人","写实 CG","写实CG","写实三维","粘土","毛毡","低多边形")),
    ("二维动画", ("赛璐璐","国风手绘","水墨","欧美卡通","美式卡通","日式卡通","卡通","扁平插画","漫画线稿","动态漫")),
    ("真人实拍", ("写实电影感","都市偶像","复古港风","古装实拍","风格化实拍")),
    ("其他动画", ("定格","定格实拍质感","剪纸","剪纸质感","皮影","皮影质感","沙画","像素","像素风")),
)

STYLE_AMBIGUOUS = {"三渲二": ("二维动画", "三维动画"), "卡通渲染": ("二维动画", "三维动画")}

Q1_STYLE_KEYWORDS = tuple(dict.fromkeys(
    [k for _, ks in STYLE_FORM_TABLE for k in ks if k not in ("定格", "剪纸", "皮影", "沙画", "像素", "像素风")]
    + list(STYLE_AMBIGUOUS)
))

def style_owner_hits(text):
    text = text or ""
    owners_by_token = {}
    for owner, toks in STYLE_FORM_TABLE:
        for k in toks:
            owners_by_token.setdefault(k, set()).add(owner)
    for k, owners in STYLE_AMBIGUOUS.items():
        owners_by_token.setdefault(k, set()).update(owners)
    matches = []
    for k, owners in owners_by_token.items():
        start = text.find(k)
        while start != -1:
            matches.append((start, start + len(k), k, tuple(sorted(owners))))
            start = text.find(k, start + 1)
    out = []
    for a, b, k, owners in matches:
        if any(a2 <= a and b2 >= b and (b2 - a2) > (b - a) for a2, b2, _, _ in matches):
            continue
        out.append((k, owners))
    return list(dict.fromkeys(out))

def choice_payload(raw):
    t = (raw or "").strip()
    t = re.sub(r"^[A-Za-z]\s*[、.．:：]?\s*", "", t)
    t = re.sub(r"^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]\s*[、.．:：]?\s*", "", t)
    t = re.sub(r"^[甲乙丙丁戊己庚辛壬癸]\s*[、.．:：]?\s*", "", t)
    return t.strip(" 、.．:：;；")

def selected_forms(raw):
    t = normalize_choice_text(raw)
    layer_text = strip_option_code(raw)
    if "混合形式" in t:
        layers = set()
        live_text = layer_text.replace("定格实拍", "")
        if "真人" in live_text or "实拍" in live_text or re.search(r"live[-\s]?action", live_text, re.I):
            layers.add("真人实拍")
        if "二维" in layer_text or re.search(r"2\s*D", layer_text, re.I):
            layers.add("二维动画")
        if "三维" in layer_text or re.search(r"3\s*D", layer_text, re.I):
            layers.add("三维动画")
        if any(k in layer_text for k in ("定格","剪纸","皮影","沙画","像素","其他动画")): layers.add("其他动画")
        return "混合形式", layers
    if "三维动画" in t: return "三维动画", {"三维动画"}
    if "二维动画" in t: return "二维动画", {"二维动画"}
    if any(k in t for k in ("定格","剪纸","皮影","沙画","像素","其他动画")): return "其他动画", {"其他动画"}
    if "真人实拍" in t: return "真人实拍", {"真人实拍"}
    return "", set()

def form_in_text(form, text):
    if form == "其他动画":
        return any(k in text for k in ("定格","剪纸","皮影","沙画","像素","其他动画"))
    return form in text

def scope_record_candidate(s):
    if not s:
        return False
    if re.match(r"^Q\s*[0-9０-９]+", s) and "建库范围" in s:
        return True
    if s.startswith("建库范围确认"):
        return True
    if re.match(r"^建库范围\s*确认", s):
        return True
    if re.match(r"^建库范围\s*[:：]", s):
        return True
    return False

def check_confirmation(pr, W):
    notes = pr.get("notes", "") or ""
    if "视觉定位确认记录" not in notes:
        W.append(f"{pr.path}｜{pr.id}：Project.notes 缺「视觉定位确认记录」（R-29/R-60）：须逐维保留题目原文、候选原文、用户选择与用户原话，不能只留「1B/2C」类代号")
        return
    qdefs = [("Q1","视觉表现形式"),("Q2","画面比例"),("Q3","美术风格"),("Q4","影像质感与镜头语言"),("Q5","色彩与光影")]
    lines = {}
    missing = []
    for q, dim in qdefs:
        ln = confirmation_line(notes, q)
        if not ln:
            missing.append(q + " " + dim)
            continue
        lines[q] = ln
        for label in ("题目","候选","用户选择","用户原话"):
            if not confirmation_part(ln, label):
                W.append(f"{pr.path}｜{pr.id}：视觉定位确认记录 {q}（{dim}）缺「{label}」；须按 01 提问模板逐维记录（R-29）")
    if missing:
        W.append(f"{pr.path}｜{pr.id}：Project.notes 的视觉定位确认记录缺 {'、'.join(missing)}（R-29/R-60）")
    prefix = f"{pr.path}｜{pr.id}"
    for ln in notes.splitlines():
        s = normalize_scope_line(ln)
        if not scope_record_candidate(s):
            continue
        raw_echo = ln.strip()
        if re.match(r"^Q\s*[0-9０-９]+", s):
            W.append(f"{prefix}：建库范围被编入 Q 编号（{raw_echo[:40]}…）；建库范围是独立域，须另起一行以「建库范围确认：」记录，不占用 Q 编号（R-29）")
            continue
        if not re.match(r"^建库范围确认[:：]", s):
            W.append(f"{prefix}：建库范围记录格式不符（「{raw_echo[:40]}…」）；须另起一行写「建库范围确认：全量建库 / 先建本批｜用户原话：“…”」，不占用 Q 编号（R-29）")
            continue
        value = re.split(r"[:：]", s, 1)[1].strip()
        if re.search(r"<[^<>\n]*>", value):
            W.append(f"{prefix}：建库范围确认行仍含 <…> 占位文本，交付前必须替换为实际确认值（R-29）")
        elif not value or not any(k in value for k in ("全量", "本批")) or "用户原话" not in value:
            W.append(f"{prefix}：建库范围确认行不完整（须为「建库范围确认：全量建库 / 先建本批｜用户原话：“…”」，R-29）")
    q1 = lines.get("Q1","")
    q3 = lines.get("Q3","")
    if q1:
        cand1 = confirmation_part(q1, "候选")
        sel1 = confirmation_part(q1, "用户选择")
        lack = []
        if "真人实拍" not in cand1: lack.append("真人实拍")
        if "二维动画" not in cand1: lack.append("二维动画")
        if "三维动画" not in cand1: lack.append("三维动画")
        if not any(x in cand1 for x in ("定格","剪纸","皮影","沙画","像素","其他动画")): lack.append("定格/剪纸/皮影/沙画/像素等其他动画")
        if "混合形式" not in cand1: lack.append("混合形式")
        if lack:
            W.append(f"{pr.path}｜{pr.id}：Q1 视觉表现形式的候选未列全五类，缺 {'、'.join(lack)}；Q1 不受 2 到 3 个候选限制（R-60）")
        style_kw = Q1_STYLE_KEYWORDS
        bad1 = [k for k in style_kw if k in cand1]
        dot1 = re.search(r"(真人实拍|二维动画|三维动画|混合形式|其他动画)\s*[·・]", cand1)
        if bad1:
            W.append(f"{prefix}：Q1 候选混入美术风格词（{'、'.join(bad1)}）；表现形式与美术风格必须分开确认，不得把成品风格包放进 Q1（R-60）")
        if dot1:
            W.append(f"{prefix}：Q1 候选出现「{dot1.group(0)}」，疑似把表现形式与美术风格用中点拼成成品风格包；Q1 只能列纯形式（R-60）")
        badsel = [k for k in style_kw if k in sel1]
        dot_sel = re.search(r"(真人实拍|二维动画|三维动画|混合形式|其他动画)\s*[·・]", sel1)
        if dot_sel:
            badsel.append("形式 + 风格拼接")
        if badsel:
            W.append(f"{prefix}：Q1 用户选择含美术风格（{sel1}）；用户只选表现形式时，必须另出 Q3 确认美术风格（R-60）")
        if sel1 and not selected_forms(sel1)[0]:
            W.append(f"{prefix}：Q1 用户选择「{sel1}」缺规范形式名（只写代号或无法识别到五类之一）；必须写规范形式名，有代号时一并保留（R-29/R-60）")
    for q, dim in (("Q2","画面比例"),("Q3","美术风格"),("Q4","影像质感与镜头语言"),("Q5","色彩与光影")):
        ln = lines.get(q, "")
        if not ln:
            continue
        val = confirmation_part(ln, "用户选择")
        if val and not choice_payload(val):
            W.append(f"{prefix}：{q}（{dim}）用户选择「{val}」只有代号或缺少规范值；须写规范名 / 规范值（有代号时一并保留，不得只写代号；R-29）")
    if q3:
        dep3 = confirmation_part(q3, "依赖")
        sel1 = confirmation_part(q1, "用户选择")
        form_sel, layer_forms = selected_forms(sel1)
        dep_ok = "Q1" in dep3
        if dep_ok and form_sel:
            if form_sel == "混合形式":
                dep_ok = ("混合" in dep3) or (bool(layer_forms) and any(form_in_text(f, dep3) for f in layer_forms))
            else:
                dep_ok = form_in_text(form_sel, dep3)
        if not dep_ok:
            W.append(f"{prefix}：Q3 美术风格须写明「依赖：Q1=<已选表现形式>」，且依赖的形式须与 Q1 用户选择一致（R-60）")
        if q1 and form_sel == "三维动画":
            cand3 = confirmation_part(q3, "候选")
            realistic = any(k in cand3 for k in ("半写实","写实数字人","写实 CG","写实CG","写实三维"))
            cartoon = any(k in cand3 for k in ("皮克斯","卡通","国风 3D","国风3D","粘土","毛毡","低多边形","赛璐璐"))
            if not (realistic and cartoon):
                W.append(f"{prefix}：Q1 选三维动画时，Q3 候选须同时列卡通向（如皮克斯式卡通 3D / 国风 3D / 粘土等）与写实向（如半写实数字人 / 写实 CG 等）；R-60")
        allowed_forms = set()
        if form_sel == "混合形式":
            allowed_forms = set(layer_forms)
        elif form_sel:
            allowed_forms = {form_sel}
        if allowed_forms:
            cand3 = confirmation_part(q3, "候选")
            hits = [f"{k}→{'/'.join(owners)}" for k, owners in style_owner_hits(cand3) if not (set(owners) & allowed_forms)]
            if hits:
                W.append(f"{prefix}：Q3 候选含不属于 Q1 已选形式「{form_sel}」的风格词（{'、'.join(hits)}）；候选只能来自 Q1 已选形式下的风格表（R-60）")

def normalize_scope_line(raw):
    t = (raw or "").strip()
    t = re.sub(r"^(?:>\s*)+", "", t)
    t = re.sub(r"^(?:(?:[-*+]|\d+[.、)]|[（(]\d+[）)])\s*)+", "", t).strip()
    t = t.replace("**", "").replace("*", "").replace(chr(96), "")
    t = t.replace("\u3000", " ").replace("：", ":")
    return re.sub(r"[ \t]+", " ", t).strip()

def inventory_sections(path):
    sections = []
    try:
        lines = read_text(path).splitlines()
    except Exception:
        return sections
    inside = False
    current = None
    for lineno, raw in enumerate(lines, 1):
        s = normalize_scope_line(raw)
        m = re.match(r"^##\s*(实物盘点.*)$", s)
        if m:
            current = {"title": m.group(1).strip(), "raw": raw.strip(), "line": lineno, "scope_lines": [], "lines": []}
            sections.append(current)
            inside = True
            continue
        if inside and re.match(r"^##\s+", s):
            inside = False
            current = None
            continue
        if not inside or current is None:
            continue
        current["lines"].append(raw)
        if re.match(r"^建库范围\s*[:：]", s):
            current["scope_lines"].append(s)
    return sections

def check_inventory_scope(path, W):
    sections = inventory_sections(path)
    if not sections:
        return
    for idx, sec in enumerate(sections, 1):
        if sec["title"] != "实物盘点表（不导入）":
            W.append(f"{path}：盘点表标题不规范（「{sec['raw']}」），须逐字写「## 实物盘点表（不导入）」（R-57）")
        if not sec["scope_lines"]:
            W.append(f"{path}：盘点表缺「建库范围：…」结论行（第 {idx} 个盘点表，标题：{sec['title']}）；该节须写全量建库 / 先建本批 / 无需 + 依据（R-57）")
            continue
        for s in sec["scope_lines"]:
            value = re.split(r"[:：]", s, 1)[1].strip()
            if re.search(r"<[^<>\n]*>", value):
                W.append(f"{path}：盘点表建库范围行仍含 <…> 占位文本，交付前必须替换（R-57）")
                continue
            if "无需" in value:
                if "依据" not in value:
                    W.append(f"{path}：盘点表建库范围写「无需」时必须写依据（如：无设定清单 / 清单未覆盖全剧；R-57）")
                continue
            if not any(k in value for k in ("全量", "本批")):
                W.append(f"{path}：盘点表建库范围行须写「全量建库 / 先建本批 / 无需（依据：…）」（R-57）")

def inventory_scope_groups(path):
    groups = []
    for sec in inventory_sections(path):
        kinds = []
        for s in sec["scope_lines"]:
            value = re.split(r"[:：]", s, 1)[1].strip()
            if re.search(r"<[^<>\n]*>", value):
                kinds.append("unknown")
            elif "无需" in value:
                kinds.append("none")
            elif "本批" in value:
                kinds.append("batch")
            elif "全量" in value:
                kinds.append("full")
            else:
                kinds.append("unknown")
        groups.append(kinds)
    return groups

def notes_scope_kinds(notes):
    found = False
    broken = False
    kinds = []
    for ln in (notes or "").splitlines():
        s = normalize_scope_line(ln)
        if not scope_record_candidate(s):
            continue
        found = True
        if re.match(r"^Q\s*[0-9０-９]+", s):
            broken = True
            continue
        if not re.match(r"^建库范围确认[:：]", s):
            broken = True
            continue
        value = re.split(r"[:：]", s, 1)[1]
        if re.search(r"<[^<>\n]*>", value):
            broken = True
            continue
        if "无需" in value or "用户原话" not in value or not any(k in value for k in ("全量", "本批")):
            broken = True
            continue
        if "本批" in value:
            kinds.append("batch")
        elif "全量" in value:
            kinds.append("full")
        else:
            broken = True
    return kinds, bool(found and broken)

def scope_kind_label(kind):
    if kind == "none":
        return "无需"
    if kind == "full":
        return "全量建库"
    return "先建本批"

def check_scope_consistency(paths, projects, W):
    project_paths = {pr.path for pr in projects}
    for p in paths:
        groups = inventory_scope_groups(p)
        conflict_groups = set()
        for gi, kinds in enumerate(groups):
            inv_set = {k for k in kinds if k != "unknown"}
            if len(inv_set) > 1:
                conflict_groups.add(gi)
                labels = [scope_kind_label(k) for k in ("full", "batch", "none") if k in inv_set]
                W.append(f"{p}：同一处盘点表有多条互相冲突的建库范围结论（{'、'.join(labels)}）；同一处只能有一个范围结论（R-57）")
        if p not in project_paths:
            continue
        notes_kinds = []
        notes_broken = False
        for pr in projects:
            if pr.path != p:
                continue
            ks, br = notes_scope_kinds(pr.get("notes", "") or "")
            notes_kinds.extend(ks)
            notes_broken = notes_broken or br
        notes_set = set(notes_kinds)
        if len(notes_set) > 1:
            labels = [scope_kind_label(k) for k in ("full", "batch") if k in notes_set]
            W.append(f"{p}：Project.notes 有多条互相冲突的建库范围确认（{'、'.join(labels)}）；同一处只能有一个范围结论（R-29/R-57）")
            continue
        if notes_broken:
            continue
        notes_kind = next(iter(notes_set)) if notes_set else None
        if not groups or 0 in conflict_groups:
            continue
        inv_set = {k for k in groups[0] if k != "unknown"}
        for k in [x for x in ("full", "batch", "none") if x in inv_set]:
            inv_label = scope_kind_label(k)
            if k == "none":
                if notes_kind in ("full", "batch"):
                    W.append(f"{p}：盘点表建库范围结论为「无需」，但 Project.notes 的范围确认为「{scope_kind_label(notes_kind)}」；两处矛盾（R-29/R-57）")
                continue
            if notes_kind is None:
                W.append(f"{p}：盘点表建库范围结论为「{inv_label}」，但 Project.notes 缺「建库范围确认：…｜用户原话：…」行（R-29/R-57）")
            elif notes_kind != k:
                W.append(f"{p}：盘点表建库范围结论为「{inv_label}」，与 Project.notes 的范围确认（{scope_kind_label(notes_kind)}）不一致（R-29/R-57）")

def inventory_row_parts(raw):
    s = normalize_scope_line(raw).replace("｜", "|")
    if s.count("|") < 2:
        return s, []
    cells = [c.strip() for c in s.strip("|").split("|")]
    return s, cells

BUILD_ITEM_RE = re.compile(r"(?<![不未切勿])(?:新建|建)\s*(Characters?|角色|Scenes?|场景|Props?|道具)")
def build_item_section(token):
    t = token.lower()
    if t.startswith("character") or token == "角色":
        return "Characters", "Character", "TMP_CHARACTER"
    if t.startswith("scene") or token == "场景":
        return "Scenes", "Scene", "TMP_SCENE"
    return "Props", "Prop", "TMP_PROP"

def check_inventory_reconciliation(per, E, W):
    all_defined = {"Characters": set(), "Scenes": set(), "Props": set()}
    for _, all_objs in per.items():
        for o in all_objs:
            if o.section in all_defined:
                all_defined[o.section].add(o.id)
    for p, objs in per.items():
        sections = inventory_sections(p)
        new_assets = [o for o in objs if o.section in ("Characters","Scenes","Props")]
        if new_assets and not sections:
            labels = "、".join(x for x in ("Characters","Scenes","Props") if any(o.section == x for o in new_assets))
            E.append(f"{p}：本文件定义了新资产（{labels}）但缺「## 实物盘点表（不导入）」；定义新资产的基线或补充包必须附盘点表（R-57）")
        if not sections:
            continue
        pending_text = ""
        try:
            raw_lines = read_text(p).splitlines()
        except Exception:
            raw_lines = []
        capturing = False
        for rl in raw_lines:
            raw = rl.strip()
            ns = normalize_scope_line(rl)
            if "待后续补充包对象清单" in ns:
                capturing = True
                if inventory_row_parts(rl)[1]:
                    pending_text += "\n" + ns
                continue
            if not capturing:
                continue
            if (not raw) or raw.startswith(("#", ">", "备注", "说明", "建库范围")):
                capturing = False
                continue
            if inventory_row_parts(rl)[1]:
                pending_text += "\n" + ns
        inv_ids = {"Characters": set(), "Scenes": set(), "Props": set()}
        inv_rows = {}
        for idx, sec in enumerate(sections, 1):
            text = "\n".join(sec.get("lines", []) or [])
            miss3 = [x for x in ("清单件数","剧本盘点件数","实际建库件数") if x not in text]
            if "三口径统计" not in text or miss3:
                W.append(f"{p}：第 {idx} 个盘点表缺「三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）」（R-57）")
            norm = text.replace("－", "−").replace("—", "−").replace("–", "−").replace("-", "−").replace(" ", "")
            missd = [x for x in ("说话人−角色","场次地点−场景","剧本实物−道具") if x not in norm]
            if "三类差集" not in text or missd:
                W.append(f"{p}：第 {idx} 个盘点表缺「三类差集：说话人−角色 / 场次地点−场景 / 剧本实物−道具」（R-57）")
            for raw in sec.get("lines", []) or []:
                s, cells = inventory_row_parts(raw)
                if not cells:
                    continue
                for m in BUILD_ITEM_RE.finditer(s):
                    section, token, prefix = build_item_section(m.group(1))
                    row_ids = re.findall(re.escape(prefix) + r"_\d+", s)
                    if row_ids:
                        inv_ids[section].update(row_ids)
                        for rid in row_ids:
                            inv_rows.setdefault((section, rid), s)
                    else:
                        nm = cells[1] if len(cells) > 1 else "?"
                        E.append(f"{p}：盘点表「建 {token}」条目未写实际 {prefix} ID（第 {idx} 个盘点表，对象：{nm}）；须写「建 {token} → {prefix}_xxx」（R-57）")
                if has_variant_build_row(s):
                    row_ids = variant_target_ids(s)
                    if row_ids:
                        for rid in row_ids:
                            if rid.startswith("TMP_CHARACTER_"):
                                section = "Characters"
                            elif rid.startswith("TMP_SCENE_"):
                                section = "Scenes"
                            else:
                                section = "Props"
                            inv_ids[section].add(rid)
                            inv_rows.setdefault((section, rid), s)
                    else:
                        nm = cells[1] if len(cells) > 1 else "?"
                        E.append(f"{p}：盘点表「建资产变体」条目未写实际 TMP ID（第 {idx} 个盘点表，对象：{nm}）；须写「建 Prop → TMP_PROP_xxx（资产变体，由…变化而来）」（R-57）")
        for section, token, prefix in (("Characters","Character","TMP_CHARACTER"), ("Scenes","Scene","TMP_SCENE"), ("Props","Prop","TMP_PROP")):
            own = {o.id for o in objs if o.section == section}
            for pid in sorted(inv_ids[section] - own):
                if pid in all_defined[section]:
                    continue
                row = inv_rows.get((section, pid), "")
                if VARIANT_CHAIN_RE.search(row) or (pending_text and pid in pending_text):
                    W.append(f"{p}：盘点表「建 {token}」写了 {pid}，但本包与本次传入的文件中均未找到该对象定义；若它由同批 / 后续补充包定义，请把对应补充包一起交给校验器（跨批待核 W；R-57）")
                    continue
                E.append(f"{p}：盘点表「建 {token}」写了 {pid}，但本包 {section} 未定义该对象，且同批文件中也没有定义（按包对账；R-57）")
            for pid in sorted(own - inv_ids[section]):
                E.append(f"{p}：本包 {section} 定义的 {pid} 未在盘点表「建 {token}」条目出现（盘点与 {section} 双向对账；R-57）")

LOC_EXT_TOKENS = sorted(("日间","夜间","清晨","上午","中午","下午","傍晚","凌晨","黄昏","白天","晚上","内景","外景","室内","室外","屋内","屋外","雨天","雪天","阴天","晴天","雾天","雨夜","雪夜","暴雨","大雨","小雨","雷雨","风雨","日景","夜景","日","夜","内","外","早","晚","晨","昏","雨","雪","风","晴","阴","雾","霜","春","夏","秋","冬"), key=len, reverse=True)
LOC_EXT_RE = re.compile(r"^(?:" + "|".join(re.escape(x) for x in LOC_EXT_TOKENS) + r")+$")
def normalize_location_key(raw):
    s = (raw or "").strip().replace("（", "(").replace("）", ")").replace("／", "/")
    def drop_ann(m):
        inner = re.sub(r"[\s/／、,，;；·\-—–]+", "", m.group(1))
        return "" if inner and LOC_EXT_RE.match(inner) else m.group(0)
    s = re.sub(r"\(([^()]*)\)", drop_ann, s)
    return re.sub(r"\s+", "", s)

def check_scene_merge_registry(paths, per, E, W):
    registry = set()
    for p in paths:
        try:
            txt = read_text(p)
        except Exception:
            continue
        for raw in txt.splitlines():
            s = normalize_scope_line(raw)
            if "场景合并" in s and "理由" in s:
                for sid in re.findall(r"TMP_SCENE_\d+", s):
                    registry.add(sid)
    scene_notes = {}
    reuse = {}
    for p, objs in per.items():
        for o in objs:
            if o.section == "Scenes":
                scene_notes[o.id] = o.get("notes","") or ""
            if o.section == "SceneOccurrences":
                loc = (o.get("location_description","") or "").strip()
                sid = (o.get("scene_biz_id","") or "").strip()
                sig = normalize_location_key(loc)
                if sid and sig:
                    reuse.setdefault(sid, {}).setdefault(sig, []).append(o.id)
                if not re.search(r"并入|合并|同\s*TMP_SCENE_\d+", loc):
                    continue
                ids = re.findall(r"TMP_SCENE_\d+", loc)
                target = ids[0] if ids else sid
                if target and target in registry:
                    continue
                E.append(f"{p}｜{o.id}：location_description 写了「{loc[:40]}」但缺场景合并登记；须写「场景合并：<原地点>→<TMP_SCENE_ID>｜理由：…」（写在 Project.notes 或盘点表；R-57）")
    explain_words = ("含多个地点","空间延续","多空间","分区","同一场景含","合并","同一空间","不同叫法")
    for sid in sorted(reuse):
        locs = reuse[sid]
        if len(locs) <= 1:
            continue
        notes = scene_notes.get(sid, "")
        explained = any(w in notes for w in explain_words) or sid in registry
        if explained:
            continue
        shown = "、".join(list(locs.keys())[:4])
        W.append(f"场景 {sid} 被多个不同 location_description 复用（{shown}），但场景 notes 未注明「含多个地点 / 空间延续」，也无场景合并登记；若为不同地点合并，请按 R-57 登记「场景合并：<原地点>→{sid}｜理由：…」（W；仅地点文本不同时提醒）")

def check_disposal_attribution(per, W):
    disposed = []
    short_names = []
    for p, objs in per.items():
        for sec in inventory_sections(p):
            for raw in sec.get("lines", []) or []:
                s, cells = inventory_row_parts(raw)
                if len(cells) < 3:
                    continue
                disposal = " | ".join(cells[2:])
                if "随角色" in disposal or "场景陈设" in disposal:
                    nm = cells[1]
                    nm = re.sub(r"[*_]", "", nm).replace(chr(96), "")
                    nm = re.sub(r"[（(][^）)]*[）)]", "", nm).strip()
                    kind = "随角色" if "随角色" in disposal else "场景陈设"
                    if len(nm) >= 2:
                        disposed.append((p, nm, kind))
                    elif len(nm) == 1 and "放弃机检" not in disposal:
                        short_names.append((p, nm, kind))
    for p, nm, kind in sorted(set(short_names)):
        W.append(f"{p}｜盘点表处置为「{kind}」的对象名「{nm}」过短（少于 2 字），无法核对是否被镜头点名；请写全名 / 别名（≥2 字）后核对，或在相关镜头 notes 写明归属并删除该盘点行，或在处置栏写「（单字名，放弃机检）」显式豁免（R-57；仅提示）")
    if not disposed:
        return
    disposed = list(dict.fromkeys(disposed))
    attr_words = ("随角色","场景陈设","不单建","背景","不作锚点","归属")
    # R-57：匹配口径与 R-58 一致（Props.name + aliases，长度 ≥2）。
    # 豁免只认等值：盘点处置名与道具 name / alias 相等，且该 Prop 正是本镜 shot_prop / Shot.props 引用的对象；
    # 本镜已引用该对象时以引用为准（不被文本里另一个更长的名字挤掉）。「手机」≠「手机屏·招聘」。
    prop_names = {}
    shot_prop_refs = {}
    for p, objs in per.items():
        for o in objs:
            if o.section == "Props":
                aliases = re.split(r"[、,，;；/\s]+", o.get("aliases","") or "")
                for nm in [o.get("name","") or ""] + aliases:
                    nm = nm.strip()
                    if len(nm) >= 2:
                        prop_names.setdefault(nm, set()).add(o.id)
            if o.section == "Relationships" and (o.get("relation_kind","") or "").strip() == "shot_prop":
                s = (o.get("source_biz_id","") or "").strip()
                t = (o.get("target_biz_id","") or "").strip()
                if s and t:
                    shot_prop_refs.setdefault(s, set()).add(t)
            if o.section == "Shots":
                refs = set(re.findall(r"TMP_PROP_\d+", o.get("props","") or ""))
                if refs:
                    shot_prop_refs.setdefault(o.id, set()).update(refs)
    # D2：按 Prop ID 归并同一道具的多个处置名（name + 别名各写一行时，每镜只报一条）
    disposed_ident = {}
    for source, nm, kind in disposed:
        pids = frozenset(prop_names.get(nm, set()))
        ident = ("pids", tuple(sorted(pids))) if pids else ("name", nm)
        disposed_ident[(source, nm, kind)] = (ident, pids)
    buckets = {}
    for p, objs in per.items():
        for o in objs:
            if o.section != "Shots":
                continue
            text = "\n".join([o.get("shot_description","") or "", o.get("character_action","") or ""])
            notes = o.get("notes","") or ""
            refs = shot_prop_refs.get(o.id, set())
            hit_names_in_text = [x for x in prop_names if x in text]
            for source, nm, kind in disposed:
                if nm not in text:
                    continue
                ident, pids = disposed_ident[(source, nm, kind)]
                # 名称 / 别名等值命中 + 该 Prop 正是本镜引用对象 → 豁免（以引用为准，不被更长名字挤掉）
                if pids and (pids & refs):
                    continue
                # 最长名优先（R-58 口径）：文本里同时出现更长道具名且包含 nm 时，短名不算被点名
                if any(nm != other and nm in other for other in hit_names_in_text):
                    continue
                if nm in notes and any(w in notes for w in attr_words):
                    continue
                b = buckets.setdefault((p, ident, kind), {"shots": set(), "names": set(), "refs": set(), "has_pids": bool(pids)})
                b["shots"].add(o.id)
                b["names"].add(nm)
                b["refs"].update(refs)
    for (p, ident, kind), b in sorted(buckets.items(), key=lambda kv: (kv[0][0], sorted(kv[1]["shots"])[0], str(kv[0][1]), kv[0][2])):
        sids = sorted(b["shots"])
        names_txt = "、".join(sorted(b["names"]))
        shown = "、".join(sids[:8]) + (f" 等 {len(sids)} 镜" if len(sids) > 8 else "")
        if b["has_pids"]:
            why = "但已建 Prop、本镜没有对应的 shot_prop / props 引用"
        else:
            why = "但未建同名 Prop"
        if b["refs"]:
            why += f"（这些镜头引用的其它道具：{'、'.join(sorted(b['refs']))}，不是该对象）"
        W.append(f"{p}｜{sids[0]}：{len(sids)} 个镜头描述点名盘点表处置为「{kind}」的对象「{names_txt}」，{why}，notes 也没有该对象的归属说明（如 {shown}；R-57；模糊判断仅 W）")

def check_variant_record_consistency(per, E, W):
    # 跨文件归属：盘点行的变体标记不能只看本文件的 defs（本体通常在基线 / 分集）
    shared_home = {}
    file_role = {}
    for q, q_objs in per.items():
        q_has_project = any(o.section == "Project" for o in q_objs)
        q_has_episode = any(is_episode_object(o) for o in q_objs)
        file_role[q] = "baseline" if q_has_project else ("episode" if q_has_episode else "supplement")
        for o in q_objs:
            if o.section in ("Characters","Scenes","Props"):
                shared_home.setdefault(o.id, q)
    cross_variant_marks = {}
    for q, q_objs in per.items():
        for sec in inventory_sections(q):
            for raw in sec.get("lines", []) or []:
                s, cells = inventory_row_parts(raw)
                if not cells:
                    continue
                for rid in variant_target_ids(s):
                      home = shared_home.get(rid)
                      if home is None or home == q:
                          continue
                      if file_role.get(home) in ("baseline","episode"):
                          cross_variant_marks.setdefault((home, rid), set()).add(q)
    reported_variant_errors = set()
    for p, objs in per.items():
        shared = [o for o in objs if o.section in ("Characters","Scenes","Props")]
        defs = {o.id for o in shared}
        if not defs:
            continue
        has_project = any(o.section == "Project" for o in objs)
        has_episode = any(is_episode_object(o) for o in objs)
        variant_ids = set()
        for o in shared:
            notes = o.get("notes","") or ""
            if any(m.group(1) != o.id for m in VARIANT_CHAIN_RE.finditer(notes)):
                variant_ids.add(o.id)
        for sec in inventory_sections(p):
            for raw in sec.get("lines", []) or []:
                s, cells = inventory_row_parts(raw)
                if not cells:
                    continue
                for rid in variant_target_ids(s):
                    if rid in defs:
                        variant_ids.add(rid)
        if has_project:
            for oid in sorted(variant_ids):
                reported_variant_errors.add((p, oid))
                E.append(f"{p}｜{oid}：R-53 变体（notes 含「由 TMP_xxx 变化而来」或盘点行标为资产变体）必须定义在资产补充包（R-54），不得写在共享基线")
        elif has_episode:
            for oid in sorted(variant_ids):
                reported_variant_errors.add((p, oid))
                E.append(f"{p}｜{oid}：R-53 变体不得定义在分集；请移入资产补充包（R-54）")
        if has_episode:
            continue
        markers = PENDING_RECORD_MARKERS if has_project else PENDING_SUPPLEMENT_MARKERS
        stale = {}
        def mark(oid, where):
            stale.setdefault(oid, set()).add(where)
        for o in shared:
            notes = o.get("notes","") or ""
            if any(k in notes for k in markers):
                mark(o.id, f"{o.section} notes")
        for sec in inventory_sections(p):
            raw_lines_sec = sec.get("lines", []) or []
            for raw in raw_lines_sec:
                s, cells = inventory_row_parts(raw)
                if not cells:
                    continue
                if not any(k in s for k in markers):
                    continue
                row_ids = variant_target_ids(s)
                if not row_ids and not is_variant_inventory_row(s):
                    target_s = VARIANT_CHAIN_RE.sub("", s)
                    row_ids = re.findall(r"TMP_[A-Z0-9_]+_\d+", target_s)
                for rid in row_ids:
                    if rid in defs:
                        mark(rid, "盘点行")
        try:
            raw_lines = read_text(p).splitlines()
        except Exception:
            raw_lines = []
        capturing = False
        for rl in raw_lines:
            raw = rl.strip()
            ns = normalize_scope_line(rl)
            if "待后续补充包对象清单" in ns:
                capturing = True
                for rid in re.findall(r"TMP_[A-Z0-9_]+_\d+", VARIANT_CHAIN_RE.sub("", ns)):
                    if rid in defs:
                        mark(rid, "待后续补充包对象清单")
                continue
            if not capturing:
                continue
            if (not raw) or raw.startswith(("#", ">", "备注", "说明", "建库范围")):
                capturing = False
                continue
            for rid in re.findall(r"TMP_[A-Z0-9_]+_\d+", VARIANT_CHAIN_RE.sub("", ns)):
                if rid in defs:
                    mark(rid, "待后续补充包对象清单")
        for o in objs:
            if o.section != "Issues":
                continue
            text = (o.get("description","") or "") + " " + (o.get("reason","") or "")
            if any(k in text for k in markers):
                oid = (o.get("object_biz_id","") or "").strip()
                if oid in defs:
                    mark(oid, f"Issue {o.id}")
        for oid, locs in sorted(stale.items()):
            where = "、".join(sorted(locs))
            W.append(f"{p}｜{oid}：该对象已在本包定义，但 {where} 仍把它记为待补充包 / 基线未定义（记录过期；R-53/R-57）")
    for (home, rid), srcs in sorted(cross_variant_marks.items()):
        if (home, rid) in reported_variant_errors:
            continue
        role_label = "共享基线" if file_role.get(home) == "baseline" else "分集"
        src_sorted = sorted(srcs)
        src_txt = "、".join(os.path.basename(q) for q in src_sorted)
        E.append(f"{src_sorted[0]}｜{rid}：R-53 盘点行（{src_txt}）把定义在{role_label}（{os.path.basename(home)}）的 {rid} 标为资产变体；变体必须定义在资产补充包（R-54），不得写在{role_label}")

VARIANT_MAX_EDGES = 2
def check_asset_variant_relations(per, supplement_paths, E, W):
    objects = {}
    for p, objs in per.items():
        for o in objs:
            objects.setdefault(o.id, (o, p))
    rels = []
    for p, objs in per.items():
        for o in objs:
            if o.section != "Relationships":
                continue
            if (o.get("relation_kind","") or "").strip() != "asset_variant":
                continue
            s = (o.get("source_biz_id","") or "").strip()
            t = (o.get("target_biz_id","") or "").strip()
            rels.append((p, o, s, t))
    # 一个变体只能有一个直接本体
    by_source = {}
    for p, o, s, t in rels:
        if s:
            by_source.setdefault(s, []).append((p, o.id, t))
    for s, items in sorted(by_source.items()):
        if len(items) > 1:
            desc = "；".join(f"{rid} → {t or '空'}（{p}）" for p, rid, t in items)
            E.append(f"{items[0][0]}｜{s}：同一变体只能有一个直接本体，现有 {len(items)} 条 asset_variant：{desc}（R-53）")
    # 锚点依赖：直接本体必须有 anchor
    for p, o, s, t in rels:
        if not t:
            continue
        tgt = objects.get(t, (None, None))[0]
        if tgt is None or tgt.section not in ASSET_SECTIONS:
            continue
        has_anchor = any(x.section == "Prompts" and (x.get("purpose","") or "") == "anchor" and (x.get("owner_biz_id","") or "").strip() == t for x, _ in objects.values())
        if not has_anchor:
            E.append(f"{p}｜{o.id}：asset_variant 的直接本体 {t} 没有 anchor 提示词，变体无法对齐本体（R-36）")
    # 环与链深上限：最多 3 个对象（本体 + 最多 2 个变体）= 最多 2 条边
    adj = {}
    for p, o, s, t in rels:
        if s and t and s != t and s not in adj:
            adj[s] = (t, o.id, p)
    reported_cycles = set()
    for start in sorted(adj):
        path = []
        pos = {}
        cur = start
        cycle = None
        while cur in adj:
            if cur in pos:
                cycle = path[pos[cur]:]
                break
            pos[cur] = len(path)
            path.append(cur)
            cur = adj[cur][0]
        if cycle is not None:
            first = min(cycle)
            fi = cycle.index(first)
            ordered = cycle[fi:] + cycle[:fi]
            cycle_key = tuple(ordered)
            if cycle_key in reported_cycles:
                continue
            reported_cycles.add(cycle_key)
            rid = adj[first][1]
            p0 = adj[first][2]
            E.append(f"{p0}｜{rid}：asset_variant 形成环：{' → '.join(ordered)} → {ordered[0]}（R-53）")
            continue
        if len(path) > VARIANT_MAX_EDGES:
            rid = adj[start][1]
            p0 = adj[start][2]
            E.append(f"{p0}｜{rid}：asset_variant 链超过 3 个对象（最多 2 条边）：{' → '.join(path + [cur])}；外观已脱离原本体，应另建对象（R-53）")
    # 补充包内 notes 链 ↔ 边互校（只在定义变体的文件内）
    for p in sorted(supplement_paths):
        objs = per.get(p, [])
        shared = [o for o in objs if o.section in ASSET_SECTIONS]
        if not shared:
            continue
        local_defs = {o.id for o in shared}
        file_rels = [(o, s, t) for pp, o, s, t in rels if pp == p]
        edges_by_source = {}
        for o, s, t in file_rels:
            edges_by_source.setdefault(s, []).append((o.id, t))
        note_parents = {}
        variant_ids = set()
        for o in shared:
            parents = {m.group(1) for m in VARIANT_CHAIN_RE.finditer(o.get("notes","") or "") if m.group(1) != o.id}
            if parents:
                note_parents[o.id] = parents
                variant_ids.add(o.id)
        inv_rows_by_target = {}
        for sec in inventory_sections(p):
            for raw in sec.get("lines", []) or []:
                srow, cells = inventory_row_parts(raw)
                if not cells:
                    continue
                for rid in variant_target_ids(srow):
                    if rid in local_defs:
                        variant_ids.add(rid)
                        inv_rows_by_target.setdefault(rid, []).append(srow)
        for s in edges_by_source:
            if s in local_defs:
                variant_ids.add(s)
        for oid in sorted(variant_ids):
            rel_list = edges_by_source.get(oid, [])
            src_obj = next((x for x in shared if x.id == oid), None)
            if not rel_list:
                E.append(f"{p}｜{oid}：补充包内变体缺少 asset_variant 关系（source 写变体 ID、target 写直接本体 ID、relation_type: variant；R-53）")
            else:
                parents = note_parents.get(oid)
                targets = {t for _, t in rel_list if t}
                target_t = None
                if len(rel_list) == 1:
                    cand = rel_list[0][1]
                    tgt_obj = objects.get(cand, (None, None))[0]
                    if cand and cand != oid and src_obj is not None and tgt_obj is not None and tgt_obj.section == src_obj.section and tgt_obj.section in ASSET_SECTIONS:
                        target_t = cand
                if not parents:
                    E.append(f"{p}｜{oid}：有 asset_variant 关系但 notes 未写「由 TMP_xxx 变化而来，第 N 集起使用」的父链（R-53）")
                elif target_t is not None and not (parents & {target_t}):
                    E.append(f"{p}｜{oid}：asset_variant 的 target 必须等于 notes 中「由 TMP_xxx 变化而来」的父 ID（notes：{' / '.join(sorted(parents))}；边：{' / '.join(sorted(targets)) or '空'}；R-53）")
                # 结构合法且父子一致时，anchor 至少要有对齐本体的意图（宽松 W；无 anchor 由 R-25 E 兜底）
                if target_t is not None and parents and target_t in parents:
                    anchors = [x for x in objs if x.section == "Prompts" and (x.get("purpose","") or "") == "anchor" and (x.get("owner_biz_id","") or "").strip() == oid]
                    if anchors:
                        def aligned_text(c):
                            c = c or ""
                            if target_t in c:
                                return True
                            return ("对齐" in c or "一致" in c) and any(k in c for k in ("本体", "上一级", "原锚点"))
                        if not any(aligned_text(a.get("content","") or "") for a in anchors):
                            W.append(f"{p}｜{oid}：变体 anchor 未写明对齐直接本体 {target_t} 的锚点（需含 target ID，或「对齐…本体 / 上一级 / 原锚点」类话术；R-53）")
            if len(inv_rows_by_target.get(oid, [])) > 1:
                W.append(f"{p}｜{oid}：同一补充包盘点表多次列出该变体，请合并为一行（R-57）")
            issue_like = []
            for io in objs:
                if io.section != "Issues" or (io.get("object_biz_id","") or "").strip() != oid:
                    continue
                itext = (io.get("description","") or "") + " " + (io.get("reason","") or "")
                if ("替代" in itext) or VARIANT_CHAIN_RE.search(itext) or (("变体" in itext) and ("R-53" in itext)):
                    issue_like.append((io, itext))
            if len(issue_like) > 1:
                W.append(f"{p}｜{oid}：同一变体有多条说明替代关系的 Issue（{'、'.join(io.id for io, _ in issue_like)}），请合并为一条（R-53）")
            rel_targets = {t for _, t in rel_list if t}
            for io, itext in issue_like:
                i_parents = {m.group(1) for m in VARIANT_CHAIN_RE.finditer(itext)}
                if i_parents and rel_targets and not (i_parents & rel_targets):
                    W.append(f"{p}｜{io.id}：Issue 描述的父 ID（{' / '.join(sorted(i_parents))}）与 asset_variant 的 target（{' / '.join(sorted(rel_targets))}）不一致，请核对（R-53）")

def check_variant_effectivity(per, allobj, supplement_paths, W):
    """R-53 变体生效集（P3，仅 W）：查 Props / Characters / Scenes 中结构合法且 notes 写明唯一「第 N 集起使用」的变体；
       仅当全部分集传入（Episodes 全集都有分集对象、镜头集号可解析）时启用。
       报「提前使用变体」（M < N，三类都查）与「生效集后仍用直接本体」（M > N，仅 Props / Scenes）；
       角色换装不一定是替换，不报生效集后仍用本体。W 按文件 + 对象聚合、附镜号；
       同集并存（M == N）、N 前用本体、N 后未出场、闪回等不阻断，W 供人工确认。
       有候选变体且已传入至少一集、但分集未传齐时，给一条「检查未启用」轻 W（缺失集号按区间压缩）；
       有分集集号解析失败时另给一条独立的「检查未启用」轻 W（列出涉及文件与集号），可与未传齐同时出现；
       纯资产自检不提示。"""
    episode_num = {}
    for oid, (o, p) in allobj.items():
        if o.section == "Episodes":
            n = safe_int(o.get("episode_number"))
            if n is None:
                return
            episode_num[oid] = n
    if not episode_num:
        return
    by_source = {}
    adj = {}
    for oid, (o, p) in allobj.items():
        if o.section != "Relationships":
            continue
        if (o.get("relation_kind", "") or "").strip() != "asset_variant":
            continue
        s = (o.get("source_biz_id", "") or "").strip()
        t = (o.get("target_biz_id", "") or "").strip()
        by_source.setdefault(s, []).append(t)
        if s and t and s != t and s not in adj:
            adj[s] = t
    def chain_valid(src):
        seen = {src}
        cur = src
        edges = 0
        while cur in adj:
            nxt = adj[cur]
            if nxt in seen:
                return False
            seen.add(nxt)
            edges += 1
            if edges > VARIANT_MAX_EDGES:
                return False
            cur = nxt
        return True
    effective = {}
    for s, targets in by_source.items():
        if len(targets) != 1:
            continue
        t = targets[0]
        if not s or not t or s == t:
            continue
        vo, vp = allobj.get(s, (None, None))
        bo, bp = allobj.get(t, (None, None))
        if vo is None or bo is None:
            continue
        if vo.section not in ASSET_SECTIONS or bo.section not in ASSET_SECTIONS or vo.section != bo.section:
            continue
        if vp not in supplement_paths or not chain_valid(s):
            continue
        notes = vo.get("notes", "") or ""
        parents = {m.group(1) for m in VARIANT_CHAIN_RE.finditer(notes) if m.group(1) != s}
        if t not in parents:
            continue
        n = variant_effective_episode(notes)
        if n is None:
            continue
        effective[s] = (t, n, vo.section)
    if not effective:
        return
    # 全部分集传入：Scripts / SceneOccurrences / Shots 的 episode_biz_id 必须全部能解析
    known = set(episode_num)
    present = set()
    shots = []
    unresolvable = False
    unresolvable_files = set()
    unresolvable_eps = set()
    for p, objs in per.items():
        for o in objs:
            if o.section not in ("Scripts", "SceneOccurrences", "Shots"):
                continue
            ep = (o.get("episode_biz_id", "") or "").strip()
            if ep not in episode_num:
                unresolvable = True
                unresolvable_files.add(os.path.basename(p))
                unresolvable_eps.add(ep or "（空）")
                continue
            present.add(ep)
            if o.section == "Shots":
                shots.append((p, o, episode_num[ep]))
    missing = known - present
    if unresolvable or missing:
        # 纯资产自检：本批一集分集都没传（也没有集号解析失败）时不给这条噪音
        if not present and not unresolvable:
            return
        # 有一集分集成功解析时，才把未传齐的集号列出；全是解析失败时不把"全部缺失"当成未传
        if missing and (present or not unresolvable):
            miss_nums = sorted({episode_num[k] for k in missing})
            runs = []
            start = prev = miss_nums[0]
            for n in miss_nums[1:]:
                if n == prev + 1:
                    prev = n
                    continue
                runs.append((start, prev))
                start = prev = n
            runs.append((start, prev))
            miss_txt = "、".join(f"{a}–{b}" if a != b else str(a) for a, b in runs)
            count_txt = f"，共 {len(miss_nums)} 集" if len(miss_nums) > 1 else ""
            W.append(f"变体生效集检查未启用（本批生效集检查未执行）：分集未传齐（已声明 {len(known)} 集，本批缺第 {miss_txt} 集{count_txt}）；请传齐基线 / 补充包 / 全部分集后复校（R-53；仅提示）")
        if unresolvable:
            files_txt = "、".join(sorted(unresolvable_files))
            eps_txt = "、".join(sorted(unresolvable_eps))
            W.append(f"变体生效集检查未启用（本批生效集检查未执行）：有分集集号无法解析到 Episodes 定义（涉及文件：{files_txt}；集号：{eps_txt}）；请修正 episode_biz_id 或传齐完整文件集后复校（R-53；仅提示）")
        return
    # 镜头引用：Characters = Shot.characters ∪ shot_character；Props = Shot.props ∪ shot_prop；
    # Scenes = Shot.scene_biz_id ∪ 所属 SceneOccurrence 的 scene_biz_id
    shot_prop_targets = {}
    shot_character_targets = {}
    for oid, (o, p) in allobj.items():
        if o.section != "Relationships":
            continue
        kind = (o.get("relation_kind", "") or "").strip()
        if kind not in ("shot_prop", "shot_character"):
            continue
        s = (o.get("source_biz_id", "") or "").strip()
        t = (o.get("target_biz_id", "") or "").strip()
        if s and t:
            if kind == "shot_prop":
                shot_prop_targets.setdefault(s, set()).add(t)
            else:
                shot_character_targets.setdefault(s, set()).add(t)
    base_to_variants = {}
    for vid, (bid, n, sec) in effective.items():
        base_to_variants.setdefault((sec, bid), []).append((vid, n))
    # 先按「文件 + 对象」聚合命中，附镜号清单，避免系统性错误刷屏
    early_hits = {}
    stale_hits = {}
    for p, so, ep in shots:
        refs_by_sec = {
            "Characters": set(re.findall(r"TMP_CHARACTER_\d+", so.get("characters", "") or "")) | shot_character_targets.get(so.id, set()),
            "Props": set(re.findall(r"TMP_PROP_\d+", so.get("props", "") or "")) | shot_prop_targets.get(so.id, set()),
            "Scenes": set(re.findall(r"TMP_SCENE_\d+", so.get("scene_biz_id", "") or "")),
        }
        occ = allobj.get((so.get("scene_occurrence_biz_id", "") or "").strip(), (None, None))[0]
        if occ is not None and occ.section == "SceneOccurrences":
            refs_by_sec["Scenes"] |= set(re.findall(r"TMP_SCENE_\d+", occ.get("scene_biz_id", "") or ""))
        for sec in ("Characters", "Props", "Scenes"):
            refs = refs_by_sec[sec]
            for vid in sorted(refs):
                if vid not in effective:
                    continue
                bid, n, vsec = effective[vid]
                if vsec != sec:
                    continue
                if ep < n:
                    early_hits.setdefault((p, vid, n, bid), []).append(f"{so.id}（第{ep}集）")
            if sec == "Characters":
                # 换装不一定是替换：角色只查「提前使用变体」，不查「生效集后仍用本体」
                continue
            for bid in sorted(refs):
                for vid, n in sorted(base_to_variants.get((sec, bid), [])):
                    if n < ep:
                        stale_hits.setdefault((p, bid, vid, n), []).append(f"{so.id}（第{ep}集）")
    for (p, vid, n, bid), sids in sorted(early_hits.items()):
        W.append(f"{p}｜{vid}：变体 notes 写明「第 {n} 集起使用」，但以下镜头仍提前使用该变体：{'、'.join(sids)}；请核对应改用直接本体 {bid}，或修正 notes 的生效集（R-53；仅 W）")
    for (p, bid, vid, n), sids in sorted(stale_hits.items()):
        W.append(f"{p}｜{bid}：变体 {vid}（notes 写第 {n} 集起使用）已生效，以下镜头仍引用本体：{'、'.join(sids)}；如为闪回 / 特例可人工确认后忽略，否则请改用变体（R-53；仅 W）")

def main(paths):
    E, W = [], []
    # Y2：同一文件（按规范化绝对路径）重复传入时按一次处理，只报一条 W
    uniq_paths = []
    seen_paths = {}
    dup_paths = []
    for p in paths:
        try:
            key = os.path.normcase(os.path.realpath(p))
        except Exception:
            key = os.path.normcase(os.path.abspath(p))
        if key in seen_paths:
            dup_paths.append(p)
            continue
        seen_paths[key] = p
        uniq_paths.append(p)
    paths = uniq_paths
    if dup_paths:
        W.append(f"同一文件被传入多次，已按一次处理（{'、'.join(dup_paths)}）")
    for p in paths:
        try:
            read_text(p)
        except Exception as ex:
            print("=" * 68)
            print(f"错误：无法读取文件 {p}：{ex}")
            print("请确认文件存在且另存为 UTF-8 编码后重试；本次校验未执行。")
            print("=" * 68)
            return 2
    asset_seen, edges = {}, []
    per = {}
    allobj = {}
    for p in paths:
        objs = parse(p); per[p] = objs
        for o in objs:
            if o.id in allobj:
                E.append(f"重复定义 {o.id}：{allobj[o.id][1]} 与 {p}")
            else:
                allobj[o.id] = (o, p)
    for p in paths:
        if not per.get(p):
            E.append(f"{p}：文件没有可识别对象（空文件或结构损坏）；请确认传入了正确的规范包文件（UTF-8 / GBK）")
    ids = set(allobj)
    prior = {}
    seen = set()
    for p, objs in per.items():
        prior[p] = set(seen)
        seen |= {o.id for o in objs}
    saw_episode = False
    supplement_paths = set()
    supplement_issue_only = set()
    bad_heading_ids = {}
    mixed_paths = set()
    projects = [x[0] for x in allobj.values() if x[0].section == "Project"]
    risk_projects = [pr for pr in projects if is_real_person_risk(pr.get("visual_style","") or "")]
    real_live = bool(risk_projects)
    if real_live:
        for pr in risk_projects:
            notes = pr.get("notes","") or ""
            scan = re.sub(r"(?:尚未|未|没有|暂不|待确认|不)[^。；;，,\n]*", "", notes)
            acknowledged = any(t in scan for t in ("风险告知","真人实拍风险","写实人物风险","写实风险")) and any(w in scan for w in ("已知悉","知情","继续","同意"))
            if not acknowledged:
                style = pr.get("visual_style","") or ""
                label = "「真人实拍」" if "真人实拍" in style else "写实人物高风险形式（半写实数字人 / 写实 CG 等）"
                W.append(f"Project｜{pr.id}：visual_style 含{label}，但 Project.notes 缺写实人物风险告知与用户知情原话记录（R-56）")
    risk_face_kw = ("正脸","正对镜头","直视镜头","面部特写","脸部特写","大特写")
    for p, objs in per.items():
        shared_secs = ("Project","Characters","Scenes","Props")
        has_shared = any(o.section in shared_secs for o in objs)
        has_episode = any(is_episode_object(o) for o in objs)
        has_project = any(o.section == "Project" for o in objs)
        raw_txt = read_text(p)
        first_head = next((x.strip() for x in raw_txt.splitlines() if x.strip().startswith("#")), "")
        hint = f"{first_head} {p}"
        has_supplement_keyword = ("补充包" in hint) or ("资产补充" in hint) or ("补充基线" in hint)
        looks_like_baseline = ("基线" in hint) and not has_supplement_keyword
        is_supplement = (not has_episode) and (not has_project) and (has_supplement_keyword or (has_shared and not looks_like_baseline))
        if is_supplement:
            supplement_paths.add(p)
            if not has_supplement_keyword and has_shared:
                W.append(f"{p}：资产补充包标题 / 文件名未按 R-54 命名，须含「资产补充包」或「补充基线」；结构（共享对象且无 Project / 分集对象）已按资产补充包校验")
            if all(o.section == "Issues" for o in objs):
                supplement_issue_only.add(p)
        # R-55：对象头必须是顶层三级标题；引用块/代码块/错误层级都不会被解析
        bad_heads = []
        in_fence = False
        fence_ticks = 0
        for raw_line in raw_txt.splitlines():
            t = raw_line.strip()
            fm = re.match(r"^(\x60{3,})(.*)$", t)
            if fm:
                if not in_fence:
                    in_fence = True
                    fence_ticks = len(fm.group(1))
                elif len(fm.group(1)) >= fence_ticks and fm.group(2).strip() == "":
                    in_fence = False
                    fence_ticks = 0
                continue
            candidate = re.sub(r"^(?:>\s*)+", "", t)
            hm = re.match(r"^#{1,6}\s*(TMP_[A-Z0-9_]+)", candidate)
            if not hm:
                continue
            if in_fence or t != ("### " + hm.group(1)):
                bad_heads.append(hm.group(1))
        if bad_heads:
            bad_heading_ids[p] = set(bad_heads)
            E.append(f"{p}：对象头层级或位置不正确，解析器未识别：{'、'.join(dict.fromkeys(bad_heads))}")
        if is_supplement and saw_episode:
            W.append(f"{p}：资产补充包应在所有分集之前导入")
        if has_episode:
            saw_episode = True
        episode_hint = bool(re.search(r"第\s*\d+\s*集|TMP_EP_\d+", hint))
        mixed = has_shared and has_episode
        if mixed:
            E.append(f"{p}：同一文件混装基线与分集：{', '.join(o.id for o in objs if is_episode_object(o))}")
            mixed_paths.add(p)
        if has_project:
            base = True
        elif is_supplement:
            base = True
        elif has_shared and not mixed:
            if is_supplement:
                base = True
            else:
                if episode_hint:
                    E.append(f"{p}：分集不得定义共享对象，请拆成资产补充包（R-54）")
                else:
                    E.append(f"{p}：基线缺少 Project 段")
                mixed = True
                base = False
        else:
            base = False
        file_later = set()
        for o in objs:
            sec = o.section
            if sec not in KNOWN_SECTIONS:
                E.append(f"{p}｜{o.id}：对象位于未知章节「{sec}」（章节名不在契约内或拼写错误）")
            if not section_ok(sec, o.id):
                E.append(f"{p}｜{o.id}：对象类型与章节不一致（{sec}）")
            # 必填字段
            miss = [k for k in REQUIRED.get(sec, ()) if not (o.get(k,"") or "").strip()]
            if miss:
                E.append(f"{p}｜{o.id}：缺少必填字段 {'、'.join(miss)}")
            for dup in getattr(o,"duplicate_fields",[]):
                E.append(f"{p}｜{o.id}：同一对象内字段 {dup} 重复出现，后值会覆盖前值")
            for fld,exp_sec in FIELD_TARGET_SECTIONS.items():
                for rid in re.findall(r"TMP_[A-Z0-9_]+", o.get(fld,"") or ""):
                    tgt = allobj.get(rid,(None,))[0]
                    if tgt is not None and tgt.section != exp_sec:
                        E.append(f"{p}｜{o.id}：{fld} 引用的 {rid} 类型错误：应为{SECTION_LABELS[exp_sec]}（实际为{SECTION_LABELS.get(tgt.section,tgt.section)}）")
            if sec == "Shots":
                for fld,exp_sec in (("characters","Characters"),("props","Props")):
                    for rid in re.findall(r"TMP_[A-Z0-9_]+", o.get(fld,"") or ""):
                        tgt = allobj.get(rid,(None,))[0]
                        if tgt is not None and tgt.section != exp_sec:
                            E.append(f"{p}｜{o.id}：{fld} 只允许{SECTION_LABELS[exp_sec]} ID；{rid} 实际为{SECTION_LABELS.get(tgt.section,tgt.section)}")
            if sec == "SceneOccurrences":
                tod = (o.get("time_of_day","") or "").strip()
                ie = (o.get("interior_exterior","") or "").strip()
                if tod and tod not in TIME_OF_DAY:
                    E.append(f"{p}｜{o.id}：time_of_day 只允许 日 / 夜，现为 {tod}")
                if ie and ie not in INTERIOR_EXTERIOR:
                    E.append(f"{p}｜{o.id}：interior_exterior 只允许 内 / 外，现为 {ie}")
            if sec == "Shots":
                ss = (o.get("shot_size","") or "").strip()
                if ss and ss not in SHOT_SIZES:
                    E.append(f"{p}｜{o.id}：shot_size 只允许 远景 / 大远景 / 全景 / 中全景 / 中景 / 中近景 / 近景 / 特写 / 大特写 / 空镜，现为 {ss}")
            if real_live and sec == "Prompts" and o.get("purpose") == "shot_image":
                content = o.get("content","") or ""
                notes = o.get("notes","") or ""
                if any(k in content for k in risk_face_kw) and "风险" not in notes:
                    W.append(f"{p}｜{o.id}：写实人物镜头的 shot_image 含正脸类构图词，notes 未标风险与备选构图（R-56；仅词汇提醒，不保证审核结果）")
            if sec == "Characters":
                vp_lines = [x.strip() for x in (o.get("visual_prompt","") or "").splitlines() if x.strip()]
                if len(vp_lines) < 3:
                    W.append(f"{p}｜{o.id}：角色 visual_prompt 细项少于 3 行，可能不够画")
            if sec == "Shots" and (o.get("duration","") or "").strip():
                dv = safe_float(o.get("duration"))
                if dv is None:
                    E.append(f"{p}｜{o.id}：duration 不是有限数字：{o.get('duration')}")
                elif dv <= 0:
                    E.append(f"{p}｜{o.id}：duration 必须大于 0，现为 {o.get('duration')}")
                elif dv > 15:
                    W.append(f"{p}｜{o.id}：单镜 duration {dv:g} 秒超过 15 秒长镜提醒（W）：建议拆分；确为长镜头则在 Shot.notes 写明长镜理由（R-33/R-61）")
            # 文件角色（混装只报一条专错，避免级联假案）
            if not mixed and base and is_episode_object(o):
                E.append(f"{p}｜{o.id}：基线不得包含 {sec}")
            if not mixed and not base and sec in ("Project","Characters","Scenes","Props"):
                E.append(f"{p}｜{o.id}：分集不得定义 {sec}")
            if not mixed and not base and o.get("purpose") == "anchor":
                E.append(f"{p}｜{o.id}：分集不得写锚点 Prompt")
            if sec == "Scripts" and not mixed:
                script_ep = (o.get("episode_biz_id","") or "").strip()
                shot_eps = sorted({x.get("episode_biz_id") for x in objs if x.section == "Shots" and x.get("episode_biz_id")})
                if shot_eps and script_ep not in shot_eps:
                    E.append(f"{p}｜{o.id}：Scripts.episode_biz_id {script_ep} 与本文件镜头的 episode_biz_id {'、'.join(shot_eps)} 不一致")
            # 引用闭合：不存在 E；分集引用后文才出现的对象 W（按对象去重）
            file_ids = {x.id for x in objs}
            later_refs = set()
            for k, v in o.fields.items():
                if k.endswith("_biz_id") or k in ("characters","props"):
                    for r in re.findall(r"TMP_[A-Z0-9_]+", v):
                        if r not in ids:
                            E.append(f"{p}｜{o.id}：{k} 引用了不存在的 {r}")
                        elif not base and not mixed and r not in prior[p] and r not in file_ids:
                            later_refs.add(r)
            file_later |= later_refs
            # 关系
            if sec == "Relationships":
                kind, s, t = o.get("relation_kind"), o.get("source_biz_id"), o.get("target_biz_id")
                rt = o.get("relation_type")
                if kind and kind not in RELATION_KINDS:
                    E.append(f"{p}｜{o.id}：relation_kind 只允许 character_relation / asset_reference / asset_variant / shot_character / shot_prop，现为 {kind}")
                if kind in ("character_relation","shot_character","shot_prop"):
                    exp_src, exp_tgt = RELATION_TYPE_RULES[kind]
                    src_o = allobj.get(s,(None,))[0] if s else None
                    tgt_o = allobj.get(t,(None,))[0] if t else None
                    if src_o is not None and src_o.section != exp_src:
                        E.append(f"{p}｜{o.id}：{kind} 的 source_biz_id 必须是{SECTION_LABELS[exp_src]}，{s} 实际为{SECTION_LABELS.get(src_o.section,src_o.section)}")
                    if tgt_o is not None and tgt_o.section != exp_tgt:
                        E.append(f"{p}｜{o.id}：{kind} 的 target_biz_id 必须是{SECTION_LABELS[exp_tgt]}，{t} 实际为{SECTION_LABELS.get(tgt_o.section,tgt_o.section)}")
                if kind == "asset_reference":
                    if not mixed and not base:
                        E.append(f"{p}｜{o.id}：asset_reference 只能写在基线")
                    if not str(s or "").startswith("TMP_PROP"):
                        E.append(f"{p}｜{o.id}：asset_reference 的 source 必须是道具")
                    if not str(t or "").startswith("TMP_CHARACTER"):
                        E.append(f"{p}｜{o.id}：asset_reference 的 target 必须是角色")
                    if rt not in ("face","body"):
                        E.append(f"{p}｜{o.id}：asset_reference 的 relation_type 只能 face / body，现为 {rt}")
                    if s == t:
                        E.append(f"{p}｜{o.id}：asset_reference 自引用（source 与 target 相同）")
                    key = (s, t, rt)
                    if key in asset_seen:
                        E.append(f"{p}｜{o.id}：asset_reference 重复（{s} → {t}，{rt}）已由 {asset_seen[key]} 定义")
                    else:
                        asset_seen[key] = o.id
                    edges.append((o.id, s, t, rt))
                if kind == "asset_variant":
                    src_o = allobj.get(s,(None,))[0] if s else None
                    tgt_o = allobj.get(t,(None,))[0] if t else None
                    if not is_supplement:
                        E.append(f"{p}｜{o.id}：asset_variant 只能写在定义该变体的资产补充包，基线 / 分集不得写（R-53/R-54）")
                    local_shared = {x.id for x in objs if x.section in ASSET_SECTIONS}
                    if is_supplement and s and s not in local_shared:
                        E.append(f"{p}｜{o.id}：asset_variant 的 source（变体）必须是本补充包内定义的共享对象，{s} 不在本包定义（R-53）")
                    if rt != "variant":
                        E.append(f"{p}｜{o.id}：asset_variant 的 relation_type 只能写 variant，现为 {rt}（R-53）")
                    if s == t:
                        E.append(f"{p}｜{o.id}：asset_variant 自引用（source 与 target 相同；R-53）")
                    if src_o is not None and tgt_o is not None:
                        if src_o.section not in ASSET_SECTIONS or tgt_o.section not in ASSET_SECTIONS or src_o.section != tgt_o.section:
                            E.append(f"{p}｜{o.id}：asset_variant 两端必须同为角色 / 场景 / 道具之一（同类型），现为 {s}（{SECTION_LABELS.get(src_o.section,src_o.section)}）→ {t}（{SECTION_LABELS.get(tgt_o.section,tgt_o.section)}）（R-53）")
                if kind == "character_relation":
                    if not mixed and not base:
                        E.append(f"{p}｜{o.id}：character_relation 只能写在基线")
                    if s == t:
                        E.append(f"{p}｜{o.id}：character_relation 自引用（source 与 target 相同）")
                if kind in ("shot_character","shot_prop") and not mixed and base:
                    E.append(f"{p}｜{o.id}：{kind} 只能写在分集")
    # A5 Prompt 类型与 owner 关系
    for oid,(o,p) in allobj.items():
        if o.section == "Prompts":
            pt, ot = o.get("prompt_type",""), o.get("owner_type","")
            if pt not in ("image","video"):
                E.append(f"{p}｜{oid}：prompt_type 只允许 image / video，现为 {pt}")
            if pt == "video" and ot != "shot":
                E.append(f"{p}｜{oid}：video Prompt 只能挂 shot，现为 {ot}")
            if ot and ot not in OWNER_TYPES:
                E.append(f"{p}｜{oid}：owner_type 只允许 project / episode / character / scene / prop / shot，现为 {ot}")
            pr = o.get("purpose","")
            if pr and pr not in PROMPT_PURPOSES:
                E.append(f"{p}｜{oid}：purpose 只允许 anchor / shot_image / shot_video，现为 {pr}")
            if pr == "shot_image" and ot and ot != "shot":
                E.append(f"{p}｜{oid}：purpose=shot_image 只能挂 shot，现 owner_type={ot}")
            if pr == "anchor" and ot and ot not in ("character","scene","prop"):
                E.append(f"{p}｜{oid}：purpose=anchor 只能挂 character / scene / prop，现 owner_type={ot}")
            if pr == "shot_video" and ot and ot != "shot":
                E.append(f"{p}｜{oid}：purpose=shot_video 只能挂 shot，现 owner_type={ot}")
            if pt in ("image","video") and pr in PROMPT_PURPOSES:
                if pr in IMAGE_PURPOSES and pt != "image":
                    E.append(f"{p}｜{oid}：purpose={pr} 必须搭配 prompt_type=image，现为 {pt}")
                if pr == "shot_video" and pt != "video":
                    E.append(f"{p}｜{oid}：purpose=shot_video 必须搭配 prompt_type=video，现为 {pt}")
            target = allobj.get(o.get("owner_biz_id",""), (None,))[0] if o.get("owner_biz_id") else None
            if target is not None and ot:
                expected = EXPECTED_OWNER_TYPE.get(target.section)
                if expected != ot:
                    E.append(f"{p}｜{oid}：owner_type={ot} 与 owner_biz_id {target.id} 的实际类型 {SECTION_LABELS.get(target.section, target.section)} 不一致")
    # 场景机位
    for oid,(o,p) in allobj.items():
        if o.section == "Scenes":
            vp = "\n".join(o.vp())
            if "参考机位：" not in vp or "视角：" not in vp:
                E.append(f"{p}｜{oid}：场景 visual_prompt 缺「参考机位 / 视角」")
            else:
                cam = re.search(r"参考机位：(.+)", vp).group(1).strip()
                if cam not in CAMS:
                    E.append(f"{p}｜{oid}：参考机位「{cam}」不在允许清单内")
                ang = re.search(r"视角：(.+)", vp).group(1).strip()
                anchor = [x for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==oid and x[0].get("purpose")=="anchor"]
                for a,_ in anchor:
                    c = a.get("content","")
                    if f"参考机位：{cam}" not in c:
                        E.append(f"{p}｜{oid}：场景 anchor 的参考机位与 visual_prompt 不一致（应为 {cam}）")
                    if ang not in c:
                        E.append(f"{p}｜{oid}：场景 anchor 的视角与 visual_prompt 不一致")
        if o.section == "Props":
            vp = o.vp()
            keys = []
            for line in vp:
                if "：" in line: keys.append(line.split("：",1)[0].strip())
            seq = [k for k in keys if k in SIX]
            if len(seq) < 3:
                E.append(f"{p}｜{oid}：道具 visual_prompt 六类核心特征不足（{len(seq)} 项）")
            if seq != sorted(seq, key=SIX.index):
                E.append(f"{p}｜{oid}：道具六类顺序错（{ ' / '.join(seq) }）")
            bad = [k for k in keys if k not in SIX]
            if bad:
                W.append(f"{p}｜{oid}：道具 visual_prompt 出现非六类行（{'、'.join(bad)}）")
            sf = o.get("special_features","")
            if len(sf) > 70:
                W.append(f"{p}｜{oid}：special_features 偏长（{len(sf)} 字），建议只留一句核心外观")
            # R-31：contains_person 显式声明优先；空值按旧规则（照片类名称兜底）
            ref = [x[0] for x in allobj.values() if x[0].get("relation_kind")=="asset_reference" and x[0].get("source_biz_id")==oid]
            cp = (o.get("contains_person","") or "").strip()
            if cp and cp not in ("none","unnamed","character"):
                E.append(f"{p}｜{oid}：contains_person 取值非法：{cp}（只允许 none / unnamed / character）")
            elif cp == "character":
                if not ref:
                    E.append(f"{p}｜{oid}：contains_person=character 但缺 asset_reference")
            elif cp == "none":
                if ref:
                    E.append(f"{p}｜{oid}：contains_person=none 但存在 asset_reference")
            elif cp == "unnamed":
                if ref:
                    W.append(f"{p}｜{oid}：contains_person=unnamed 但存在 asset_reference；若画面有已建角色应改 character，并在 notes 补「另含无名者，不作锚点对齐」")
            else:
                cat = (o.get("category","") + o.get("name",""))
                if any(x in cat for x in PHOTO_CATS):
                    said_no = "画面内无人物" in (o.get("notes","") or "")
                    said_unknown = "画面内人物为无名者，无角色锚点" in (o.get("notes","") or "")
                    if not ref and not said_no and not said_unknown:
                        E.append(f"{p}｜{oid}：照片/屏显类道具缺 asset_reference，notes 也没写「画面内无人物」或「画面内人物为无名者，无角色锚点」")
            cat2 = (o.get("category","") or "") + (o.get("name","") or "")
            if any(x in cat2 for x in NON_PHYSICAL_WORDS) and "尺寸 / 比例" not in "\n".join(o.vp()):
                W.append(f"{p}｜{oid}：非实物对象不应建成 Prop；若必须入画，改建承载它的实物界面（截图/列表页/打印单）并写清承载内容")
            if cp == "none":
                carrier_text = " ".join([o.get("visual_prompt","") or "", o.get("description","") or "", o.get("notes","") or ""])
                if has_person_image(carrier_text):
                    W.append(f"{p}｜{oid}：contains_person=none，但载体内容正向描述人物图像；请按画面内容拆成独立 Prop 或改声明")
        if o.section in ("Characters","Scenes","Props"):
            anchors = [x[0] for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==oid and x[0].get("purpose")=="anchor"]
            if not anchors:
                E.append(f"{p}｜{oid}：缺 anchor 提示词")
            if o.section == "Characters":
                # C4：subject_type 值域（空 = human，旧包不强制）；非人角色锚点不应写人类专用话术
                st = (o.get("subject_type","") or "").strip()
                if st and st not in ("human","animal","object"):
                    E.append(f"{p}｜{oid}：subject_type 取值非法：{st}（只允许 human / animal / object）")
                if not st:
                    label = o.get("identity","") or ""
                    if any(x in label for x in ("猫","狗","鸟","雀","兔","纸人","木偶","傀儡","机器")):
                        W.append(f"{p}｜{oid}：subject_type 为空，但身份像非人角色；请确认填入 animal / object")
                for a in anchors:
                    c = a.get("content","")
                    # 结构性提示：视图排版由工具按目标视图生成，锚点只写固定外形
                    if "三视图" in c and "左下角" in c:
                        W.append(f"{p}｜{oid}：角色 anchor 仍含旧视图排版（三视图 + 左下角），应由工具按目标视图生成")
                    if "头部与肩部入画" in c:
                        W.append(f"{p}｜{oid}：角色 anchor 仍写「头部与肩部入画」，视图排版应由工具按目标视图生成")
                    if st in ("animal","object"):
                        positive_text = re.sub(r"(?:不写|不画|不要写|不要画|禁止|勿写|无)[^。；;，,\n]*", "", c)
                        human_kw = [kw for kw in ("同一张脸","同一发型","同一服装","同一身高","五官","肤质","妆容","脸型","头发") if kw in positive_text]
                        if human_kw:
                            W.append(f"{p}｜{oid}：subject_type={st} 但角色 anchor 出现人类专用话术（{'、'.join(human_kw)}）；按 R-20 只写该类型的固定特征")
            if o.section == "Scenes":
                for a in anchors:
                    for kw in ("材质","光线","比例 / 尺度","一致性"):
                        if kw not in a.get("content",""):
                            E.append(f"{p}｜{oid}：场景 anchor 缺「{kw}」")
                    mm = re.search(r"氛围\s*[：:]\s*([^。；;\n]+)", a.get("content",""))
                    if mm and len(mm.group(1).strip()) < 3:
                        W.append(f"{p}｜{oid}：场景 anchor 的氛围比 visual_prompt 简略，建议补细节")
            if o.section == "Props":
                for a in anchors:
                    for kw in ("光线","视角","比例 / 尺度","一致性"):
                        if kw not in a.get("content",""):
                            E.append(f"{p}｜{oid}：道具 anchor 缺「{kw}」")
        if o.section == "Shots":
            ca = o.get("camera_angle","")
            if "参考机位" in ca or ca in CAMS or re.search(r"机位\s*\d", ca):
                E.append(f"{p}｜{o.id}：camera_angle 写了场景参考机位，应只写具体镜头机位")
            ca_norm = CAM_ANGLE_SYNONYMS.get(ca, ca)
            if ca and ca_norm not in CAM_ANGLE_WORDS:
                W.append(f"{p}｜{o.id}：camera_angle「{ca}」不在建议词表内（平视/略俯/俯视/略仰/仰视/侧后方/越肩/主观视角）")
            cm = o.get("camera_movement","")
            if cm and CAM_MOVE_SYNONYMS.get(cm, cm) not in CAM_MOVES:
                W.append(f"{p}｜{o.id}：camera_movement「{cm}」不在建议词表内（固定/横移/推进/后拉/手持/摇/升降/跟拍/变焦）")
            # A2：镜头 ↔ 场次 ↔ 集
            occ = allobj.get(o.get("scene_occurrence_biz_id"), (None,))[0]
            if occ is not None and occ.section == "SceneOccurrences":
                if o.get("episode_biz_id") and occ.get("episode_biz_id") and o.get("episode_biz_id") != occ.get("episode_biz_id"):
                    E.append(f"{p}｜{o.id}：镜头所属集与场次所属集不一致")
                if o.get("scene_biz_id") and occ.get("scene_biz_id") and o.get("scene_biz_id") != occ.get("scene_biz_id"):
                    E.append(f"{p}｜{o.id}：镜头场景与场次场景不一致")
            sm = re.match(r"TMP_EP(\d+)_SH\d+", o.id)
            em = re.match(r"TMP_EP_(\d+)$", o.get("episode_biz_id","") or "")
            if sm and em and sm.group(1) != em.group(1):
                E.append(f"{p}｜{o.id}：镜头集号与 episode_biz_id 不一致")
            act = o.get("character_action","")
            if re.search(r"镜头\s*(?:摇|移|跟)|镜头[^\n，。；：]{0,8}(?:推近|拉远|推进|后拉|横移|摇镜|移镜|跟拍|环绕|升降|变焦|推镜|拉镜)|(?:环绕|升降)镜头|推近|拉远|摇镜|移镜|跟拍|变焦", act):
                W.append(f"{p}｜{o.id}：character_action 疑似写入运镜语言，动作字段只写动作/表情/临时状态")
            shots_p = [x[0] for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==o.id]
            si_count = sum(1 for x in shots_p if x.get("purpose")=="shot_image")
            if si_count == 0:
                E.append(f"{p}｜{o.id}：缺 shot_image 提示词")
            if si_count > 1:
                W.append(f"{p}｜{o.id}：同一镜头有 {si_count} 条 shot_image 提示词")
        if o.section == "Issues":
            it = (o.get("issue_type","") or "").strip()
            if it and it not in ISSUE_TYPES:
                E.append(f"{p}｜{o.id}：issue_type「{it}」不在允许值内（只允许 visual_inference / missing_source / extra_role / conflict / other）")
            ob = o.get("object_biz_id")
            if "推定" in (o.get("description","") + o.get("reason","")) and ob and o.get("object_type") != "project":
                tgt = allobj.get(ob,(None,))[0]
                if tgt and "视觉设定为推定" not in (tgt.get("notes","") or ""):
                    E.append(f"{p}｜{o.id}：视觉推定 Issue 指向的 {ob} 缺 notes 标记「视觉设定为推定，待用户确认」")
        if file_later:
            W.append(f"{p}：引用了后文才定义的对象：{'、'.join(sorted(file_later))}，请检查文件顺序（补充包须先于所有分集）")
    # 镜头号连续 / 时长
    for p, objs in per.items():
        for eo in objs:
            if eo.section == "Episodes":
                est_raw = (eo.get("estimated_duration","") or "").strip()
                if not est_raw:
                    has_shots = any(x[0].section == "Shots" and x[0].get("episode_biz_id") == eo.id for x in allobj.values())
                    if has_shots:
                        W.append(f"{p}｜{eo.id}：未填 estimated_duration，时长未校验")
                else:
                    est_val = safe_float(est_raw)
                    if est_val is None:
                        E.append(f"{p}｜{eo.id}：estimated_duration 不是有限数字：{est_raw}")
                    elif est_val <= 0:
                        E.append(f"{p}｜{eo.id}：estimated_duration 必须大于 0，现为 {est_raw}")
        if any(o.section == "Project" for o in objs): continue
        shots = [o for o in objs if o.section=="Shots"]
        if shots and not any(o.section == "Scripts" for o in objs):
            E.append(f"{p}：缺少 Scripts 段（本集剧本原文缺失）")
        nums = []
        bad_num = False
        for o in shots:
            raw_num = o.get("shot_number")
            if raw_num is None or not str(raw_num).strip():
                bad_num = True
                continue
            n = safe_int(raw_num)
            if n is None:
                E.append(f"{p}｜{o.id}：shot_number 不是整数：{o.get('shot_number')}")
                bad_num = True
            else:
                nums.append(n)
        if not bad_num and nums != list(range(1, len(nums)+1)):
            E.append(f"{p}：shot_number 不是 1..N 连续")
        occ = [o for o in objs if o.section=="SceneOccurrences"]
        sn = []
        bad_scene = False
        for o in occ:
            raw_num = o.get("scene_number")
            if raw_num is None or not str(raw_num).strip():
                bad_scene = True
                continue
            n = safe_int(raw_num)
            if n is None:
                E.append(f"{p}｜{o.id}：scene_number 不是整数：{o.get('scene_number')}")
                bad_scene = True
            else:
                sn.append(n)
        if not bad_scene and sn != list(range(1, len(sn)+1)):
            W.append(f"{p}：scene_number 不是 1..N 连续")
        dur_vals = [safe_float(o.get("duration")) for o in shots]
        total = sum(v for v in dur_vals if v is not None)
        ep = {o.get("episode_biz_id") for o in shots if o.get("episode_biz_id")}
        est = None
        for eo,_ in allobj.values():
            if eo.section=="Episodes" and eo.id in ep and eo.get("estimated_duration"):
                v = safe_float(eo.get("estimated_duration"))
                if v is not None and v > 0: est = v
        if est:
            dev = abs(total-est)/est*100
            if dev > 5:
                W.append(f"{p}：镜头时长合计 {total}s，与 Episode.estimated_duration {est:g}s 偏差 {dev:.1f}，阈值 5 个百分点")
    # 每集只允许一条 Scripts
    scripts_by_ep = {}
    for sid,(so,p) in allobj.items():
        if so.section != "Scripts" or p in mixed_paths: continue
        sep = (so.get("episode_biz_id","") or "").strip()
        if sep in scripts_by_ep:
            E.append(f"{p}｜{sid}：同一集 {sep} 有两条 Scripts（已有 {scripts_by_ep[sep]}），每集只允许一条")
        else:
            scripts_by_ep[sep] = sid
    # R-01：episode_number 项目内唯一；同类型不同 TMP ID 对象同名/近似重名提醒
    ep_numbers = {}
    name_seen = {"Characters": {}, "Scenes": {}, "Props": {}}
    name_norm_seen = {"Characters": {}, "Scenes": {}, "Props": {}}
    name_label = {"Characters": "角色", "Scenes": "场景", "Props": "道具"}
    for oid,(o,p) in allobj.items():
        if o.section == "Episodes":
            raw = o.get("episode_number")
            if raw is None or not str(raw).strip():
                continue
            n = safe_int(raw)
            if n is None or n <= 0:
                E.append(f"{p}｜{oid}：episode_number 不是正整数：{raw}")
            elif n in ep_numbers:
                E.append(f"{p}｜{oid}：episode_number 项目内重复：{n}（已有 {ep_numbers[n]}）")
            else:
                ep_numbers[n] = oid
        elif o.section in name_seen:
            nm = (o.get("name","") or "").strip()
            if not nm: continue
            lab = name_label[o.section]
            seen = name_seen[o.section]
            norm_seen = name_norm_seen[o.section]
            if nm in seen:
                W.append(f"{p}｜{oid}：{lab}名「{nm}」与 {seen[nm]} 重名（不同 TMP ID），请确认是否重复建{lab}或改名未合并")
            else:
                nn = normalize_name(nm)
                prior = norm_seen.get(nn)
                if prior and prior[0] != nm:
                    if o.section == "Props":
                        W.append(f"{p}｜{oid}：{lab}名「{nm}」与 {prior[1]} 近似重名（去空格/括号后相同，不同 TMP ID）：若是同一对象请合并；若是状态变化变体，请按 R-53 命名为「本体·变化」并在 notes 登记「由 TMP_xxx 变化而来」")
                    else:
                        W.append(f"{p}｜{oid}：{lab}名「{nm}」与 {prior[1]} 近似重名（去空格/括号后相同，不同 TMP ID），请确认是否同一对象")
                seen[nm] = oid
                norm_seen.setdefault(nn, (nm, oid))
    # 依赖：道具引用角色 → 角色必须有锚点
    for rid, s, t, rt in edges:
        tgt = allobj.get(t, (None,))[0]
        if tgt is not None and tgt.section == "Characters":
            if not any(x[0].section=="Prompts" and x[0].get("owner_biz_id")==t and x[0].get("purpose")=="anchor" for x in allobj.values()):
                E.append(f"基线｜{rid}：asset_reference 的目标 {t} 没有锚点，道具无法取得参考图")
    # 依赖：镜头 characters / props 字段 ↔ shot_* 关系
    bad_rel_pairs = {(o.get("source_biz_id"), o.get("target_biz_id")) for o,_ in allobj.values() if o.section == "Relationships" and o.get("relation_kind") not in RELATION_KINDS}
    relset = {(o.get("source_biz_id"), o.get("target_biz_id"))
                for o,_ in allobj.values() if o.get("relation_kind") in ("shot_character","shot_prop")}
    def field_leftover(raw):
        t = re.sub(r"TMP_(?:CHARACTER|PROP|SCENE)_\d+", "", raw or "")
        while True:
            t2 = re.sub(r"[（(][^（）()]*[）)]", "", t)
            if t2 == t: break
            t = t2
        t = re.sub(r"[、,，;；/\s]+", "、", t).strip("、 ")
        return t
    for oid,(o,p) in allobj.items():
        if o.section != "Shots": continue
        char_raw = o.get("characters","") or ""
        prop_raw = o.get("props","") or ""
        listed = set(re.findall(r"TMP_(?:CHARACTER|PROP)_\d+", char_raw + "、" + prop_raw))
        related = {t for (s,t) in relset if s == oid}
        for x in sorted(listed - related):
            if (oid, x) in bad_rel_pairs: continue
            E.append(f"{p}｜{oid}：字段里写了 {x}，但缺 shot_character / shot_prop 关系")
        char_bad = field_leftover(char_raw)
        prop_bad = field_leftover(prop_raw)
        char_has_id = bool(re.search(r"TMP_CHARACTER_\d+", char_raw))
        prop_has_id = bool(re.search(r"TMP_PROP_\d+", prop_raw))
        missing_chars = sorted(x for x in related - listed if x.startswith("TMP_CHARACTER_"))
        missing_props = sorted(x for x in related - listed if x.startswith("TMP_PROP_"))
        missing_other = sorted(x for x in related - listed if x not in missing_chars and x not in missing_props)
        if missing_chars and char_bad:
            if char_has_id:
                W.append(f"{p}｜{oid}：characters 字段已写 ID，但还含非 ID 内容：「{char_bad}」；有 {'、'.join(missing_chars)} 的出场关系，但字段里没有列出对应 ID")
            else:
                W.append(f"{p}｜{oid}：characters 字段值应为 TMP_CHARACTER_ 形式的 ID（当前含非 ID 内容：「{char_bad}」）；有 {'、'.join(missing_chars)} 的出场关系，但字段里没有列出对应 ID")
        elif missing_chars:
            for x in missing_chars:
                W.append(f"{p}｜{oid}：有 {x} 的出场关系，但 characters 字段没写")
        elif char_bad:
            if char_has_id:
                W.append(f"{p}｜{oid}：characters 字段已写 ID，但还含非 ID 内容：「{char_bad}」；请只保留 ID（ID 后的括号注释可保留）")
            else:
                W.append(f"{p}｜{oid}：characters 字段值应为 TMP_CHARACTER_ 形式的 ID，当前含非 ID 内容：「{char_bad}」；名称不能代替 ID")
        if missing_props and prop_bad:
            if prop_has_id:
                W.append(f"{p}｜{oid}：props 字段已写 ID，但还含非 ID 内容：「{prop_bad}」；有 {'、'.join(missing_props)} 的出场关系，但字段里没有列出对应 ID")
            else:
                W.append(f"{p}｜{oid}：props 字段值应为 TMP_PROP_ 形式的 ID（当前含非 ID 内容：「{prop_bad}」）；有 {'、'.join(missing_props)} 的出场关系，但字段里没有列出对应 ID")
        elif missing_props:
            for x in missing_props:
                W.append(f"{p}｜{oid}：有 {x} 的出场关系，但 props 字段没写")
        elif prop_bad:
            if prop_has_id:
                W.append(f"{p}｜{oid}：props 字段已写 ID，但还含非 ID 内容：「{prop_bad}」；请只保留 ID（ID 后的括号注释可保留）")
            else:
                W.append(f"{p}｜{oid}：props 字段值应为 TMP_PROP_ 形式的 ID，当前含非 ID 内容：「{prop_bad}」；名称不能代替 ID")
        for x in missing_other:
            W.append(f"{p}｜{oid}：有 {x} 的出场关系，但 characters / props 字段没写")
    # 场景陈设里嵌了道具：提示软依赖
    pname = {}
    for pid,(po,_) in allobj.items():
        if po.section != "Props": continue
        nm = (po.get("name","") or "").strip()
        if nm: pname.setdefault(nm, set()).add(pid)
    for oid,(o,p) in allobj.items():
        if o.section != "Scenes": continue
        vp_text = "\n".join(o.vp())
        if "占位" in vp_text:
            continue
        fields_by_pid = {}
        for fld,text in (("visual_prompt", vp_text), ("fixed_elements", o.get("fixed_elements","") or ""), ("description", o.get("description","") or "")):
            for nm in longest_name_hits(pname.keys(), text):
                for pid in pname[nm]:
                    fields_by_pid.setdefault(pid, []).append(fld)
        for h in sorted(fields_by_pid):
            flds = "、".join(dict.fromkeys(fields_by_pid[h]))
            where = "场景陈设" if flds == "visual_prompt" else f"场景 {flds} "
            W.append(f"{p}｜{oid}：{where}点名了道具 {h}，属软依赖——场景锚点不要写该道具的可辨外观，外观只在道具锚点定义，镜头里需要看清时补 shot_prop")
    # R-58：镜头点名已知道具（完整 name / aliases，只扫两个镜头描述字段，仅作 W 词汇提醒）
    prop_names = {}
    names_by_pid = {}
    parent_of = {}
    for pid,(po,_) in allobj.items():
        if po.section != "Props": continue
        aliases = re.split(r"[、,，;；/\s]+", po.get("aliases","") or "")
        for nm in [po.get("name","") or ""] + aliases:
            nm = nm.strip()
            if len(nm) >= 2:
                prop_names.setdefault(nm, set()).add(pid)
                names_by_pid.setdefault(pid, set()).add(nm)
        pm = re.search(r"由\s*(TMP_PROP_\d+)\s*变化而来", po.get("notes","") or "")
        if pm: parent_of[pid] = pm.group(1)
    for sid,(so,p) in allobj.items():
        if so.section != "Shots": continue
        text = "\n".join([so.get("shot_description","") or "", so.get("character_action","") or ""])
        related = {t for (s,t) in relset if s == sid}
        listed_props = set(re.findall(r"TMP_PROP_\d+", so.get("props","") or ""))
        covered = related | listed_props
        matched = {}
        for nm in longest_name_hits(prop_names.keys(), text):
            for pid in prop_names[nm]:
                matched.setdefault(pid, set()).add(nm)
        notes = so.get("notes","") or ""
        for pid in sorted(matched):
            if pid in covered: continue
            # R-53 变体链：只有变体 notes 明确「由 TMP_xxx 变化而来」指向本体，且该变体已挂关系时才抑制本体。
            if any(parent_of.get(cpid) == pid for cpid in covered):
                continue
            # notes 归属声明只豁免点名的那件道具，不按整镜豁免其他道具。
            attributed = any(w in notes for w in ("随角色","场景陈设","背景虚化","不作锚点")) and (
                pid in notes or any(nm in notes for nm in names_by_pid.get(pid, set())))
            if attributed: continue
            W.append(f"{p}｜{sid}：镜头描述点名已知道具 {pid}，但缺 shot_prop 关系，notes 也没有该道具的归属声明（R-58；仅名字词汇提醒）")
    # R-27/R-28 反向 W：notes 有推定标记但没有任何推定 Issue 覆盖
    pred_issues = []
    for iid,(io,_) in allobj.items():
        if io.section != "Issues": continue
        if "推定" in ((io.get("description","") or "") + (io.get("reason","") or "")):
            pred_issues.append(io)
    batch_cover = any(io.get("object_type") == "project" for io in pred_issues)
    for oid,(o,p) in allobj.items():
        if o.section not in ("Characters","Scenes","Props"): continue
        if "视觉设定为推定" not in (o.get("notes","") or ""): continue
        direct_cover = any(io.get("object_type") != "project" and io.get("object_biz_id") == oid for io in pred_issues)
        if not (batch_cover or direct_cover):
            W.append(f"{p}｜{oid}：notes 标注「视觉设定为推定」，但资料包没有对应的推定 Issue（R-27/R-28）")
    # 占位提醒：Prompt.content / Scene.visual_prompt 残留 <…>；Project.visual_style 自身仍为占位时跳过，模板可保持 0W
    proj_list = [pr for pr,_ in allobj.values() if pr.section == "Project"]
    template_mode = any(
        "<" in (pr.get("visual_style","") or "") and ">" in (pr.get("visual_style","") or "")
        and not re.sub(r"<[^<>\n]*>", "", pr.get("visual_style","") or "").strip()
        for pr in proj_list
    )
    if not template_mode:
        for pr in proj_list:
            for pyfield in ("visual_style","aspect_ratio"):
                pv = pr.get(pyfield,"") or ""
                if is_unfilled_value(pv):
                    W.append(f"{pr.path}｜{pr.id}：{pyfield} 未填写或仍为占位文本（{pv.strip() or '空'}），交付前必须替换为用户确认值")
        placeholder_re = re.compile(r"<[^<>\n]{1,80}>")
        for oid,(o,p) in allobj.items():
            if o.section == "Prompts":
                if placeholder_re.search(o.get("content","") or ""):
                    W.append(f"{p}｜{oid}：Prompt.content 仍含 <…> 占位文本，交付前必须替换为用户确认值")
            elif o.section == "Scenes":
                if placeholder_re.search("\n".join(o.vp())):
                    W.append(f"{p}｜{oid}：Scene.visual_prompt 仍含 <…> 占位文本，交付前必须替换为用户确认值")
        for pr in proj_list:
            check_confirmation(pr, W)
    for p in paths:
        check_inventory_scope(p, W)
    check_scope_consistency(paths, proj_list, W)
    check_inventory_reconciliation(per, E, W)
    check_scene_merge_registry(paths, per, E, W)
    check_disposal_attribution(per, W)
    check_variant_record_consistency(per, E, W)
    check_asset_variant_relations(per, supplement_paths, E, W)
    check_variant_effectivity(per, allobj, supplement_paths, W)
      # A6 台词说话人闭合（未匹配 E / 称谓后缀 W） / B2 基线跨集污染（W）
    char_names = set()
    for oid,(o,_) in allobj.items():
        if o.section == "Characters":
            char_names.add((o.get("name","") or "").strip())
            for al in re.split(r"[、,，\s]+", o.get("aliases","") or ""):
                if al.strip(): char_names.add(al.strip())
    for oid,(o,p) in allobj.items():
        if o.section == "Shots" and o.get("dialogue"):
            bad_speakers = {}
            for line in (o.get("dialogue","") or "").splitlines():
                m = re.match(r"^\s*([^：:]{1,20})[：:]", line)
                if not m: continue
                sp = m.group(1).strip()
                sp = re.sub(r"[（(].*?[)）]", "", sp).strip()
                sp = clean_speaker(sp)
                if not sp or any(x in sp for x in ("旁白","画外音","电话","广播","系统","字幕","喇叭","扩音器","电视","收音机")): continue
                if sp in char_names:
                    continue
                base = speaker_relation_base(sp)
                rel = base if (base and base != sp and base in char_names) else ""
                key = (sp, rel)
                bad_speakers[key] = bad_speakers.get(key, 0) + 1
            for (sp,rel),n in bad_speakers.items():
                if rel:
                    W.append(f"{p}｜{oid}：台词说话人「{sp}」疑似新角色（属于 {rel}），请确认是否需单独建人（本镜 {n} 句；无对白角色可建台词；画外音写入 notes）")
                else:
                    E.append(f"{p}｜{oid}：台词说话人「{sp}」未建角色（本镜 {n} 句；有台词须建角色；纯画外音/旁白/广播等写 notes 或使用既有豁免类别；R-44）")
        if o.section in ("Characters","Scenes","Props"):
            file_objs = per.get(p, [])
            is_base_file = any(x.section in ("Project","Characters","Scenes","Props") for x in file_objs) and not any(is_episode_object(x) for x in file_objs)
            if is_base_file:
                blob = "\n".join(str(o.get(k,"") or "") for k in ("appearance","clothing","visual_prompt","special_features"))
                if re.search(r"第\s*\d+\s*集", blob):
                    W.append(f"{p}｜{oid}：基线配置出现跨集变化措辞，可能需要资产变体/补充包")
    # ID Index
    for p in paths:
        if p in supplement_issue_only:
            continue
        idx = id_index(p)
        defs = {o.id for o in per[p]}
        if idx is None:
            W.append(f"{p}：缺 ID Index")
        else:
            miss = defs - idx
            if miss: W.append(f"{p}：ID Index 漏列 {len(miss)} 个（如 {sorted(miss)[0]}）")
            extra = idx - ids
            if p in bad_heading_ids:
                extra -= bad_heading_ids[p]
            if extra: W.append(f"{p}：ID Index 多列 {len(extra)} 个不存在对象（如 {sorted(extra)[0]}）")
    # 统计
    st = collections.Counter()
    for _, (o,_) in allobj.items(): st[o.section]+=1
    print("=" * 68)
    print("对象统计：", "，".join(f"{k} {v}" for k,v in st.items()))
    print(f"错误 {len(E)} 条，警告 {len(W)} 条")
    if edges:
        print("生成顺序（先角色、再道具）：")
        for rid, s, t, rt in edges:
            print(f"  {t} 锚点 → {s} 锚点（{rt}，{rid}）")
    print("=" * 68)
    for tag, arr in (("E", E), ("W", W)):
        for x in arr: print(f"[{tag}] {x}")
    return 1 if E else 0

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(2)
    sys.exit(main(sys.argv[1:]))
`
