// v2.3.9 provisional validator; maintained by the spec pack, do not maintain another copy elsewhere.
export const VALIDATE_PY_EN = String.raw`#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Short-drama asset pack validator v2.3.9 provisional
Usage: python3 validate.py baseline.md episode01.md episode02.md ...
File roles are detected from content: a file with a Project section is the baseline; shared sections without a Project section are treated as an asset supplement pack or as an episode cross-boundary violation; files without shared sections are treated as episodes (the episode number is read from TMP_EP_00N).
Output: errors E (fail; must fix) / warnings W (recommended fixes), plus a summary count.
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
        raise ValueError("not decodable as UTF-8 / GBK text") from None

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
SECTION_LABELS = {"Project":"Project","Episodes":"Episode","Scripts":"Script","Characters":"Character","Scenes":"Scene","Props":"Prop","SceneOccurrences":"SceneOccurrence","Shots":"Shot","Prompts":"Prompt","Relationships":"Relationship","Issues":"Issue"}
def is_episode_object(o):
    return o.section in ("Scripts","SceneOccurrences","Shots") or (o.section == "Prompts" and (o.get("purpose","") or "") in SHOT_LEVEL_PURPOSES)
PHOTO_CATS = ("照片","相册","海报","奖状","屏幕","画像","合影")
NON_PHYSICAL_WORDS = ("文件","账号","记录","录音","密码","聊天")
PERSON_IMAGE_RE = re.compile(r"(屏幕|画面|显示)(.{0,20}?)(人像|人脸|人物影像|登记照|照片)")
PERSON_IMAGE_NEG_RE = re.compile(r"(?:不含|不包含|没有|未出现|不出现|不展示|未展示|并非|不是|不要|无人像|无照片|无人物图像|未显示|无法显示|不能显示|无法呈现|不能呈现|显示不出|无(?!法))")
PERSON_IMAGE_POSITIVE_RE = re.compile(r"(?:无法辨认|看不清|模糊|虚化)的?$")
def has_person_image(text):
    """Whether the carrier text positively describes a person image; judged by local modifiers in the clause containing the keyword; negation does not cross punctuation, and blurred / defocused still counts as a person image."""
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
    """R-56: live-action, or realistic 3D / digital human / CG forms that look like real people."""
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
    """R-53 variant effective episode: return N when notes contain exactly one '第 N 集起使用'; return None when there is none or multiple different Ns."""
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
        W.append(f"{pr.path}｜{pr.id}：Project.notes is missing '视觉定位确认记录' (R-29/R-60): keep the original question text, original candidate text, user selection, and the user's exact words for every dimension; do not keep only codes such as '1B/2C'")
        return
    qdefs = [("Q1","visual presentation form"),("Q2","aspect ratio"),("Q3","art style"),("Q4","image texture and camera language"),("Q5","color and lighting")]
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
                W.append(f"{pr.path}｜{pr.id}：visual positioning confirmation record {q} ({dim}) is missing '{label}'; record every dimension according to the 01 question template (R-29)")
    if missing:
        W.append(f"{pr.path}｜{pr.id}：Project.notes's visual positioning confirmation record is missing {'、'.join(missing)} (R-29/R-60)")
    prefix = f"{pr.path}｜{pr.id}"
    for ln in notes.splitlines():
        s = normalize_scope_line(ln)
        if not scope_record_candidate(s):
            continue
        raw_echo = ln.strip()
        if re.match(r"^Q\s*[0-9０-９]+", s):
            W.append(f"{prefix}：the build-scope record was numbered as a Q item ({raw_echo[:40]}…); build scope is an independent dimension and must be recorded on a separate line as '建库范围确认：', not under a Q number (R-29)")
            continue
        if not re.match(r"^建库范围确认[:：]", s):
            W.append(f"{prefix}：the build-scope record has the wrong format ('{raw_echo[:40]}…'); write it on a separate line as '建库范围确认：全量建库 / 先建本批｜用户原话：“…”', without using a Q number (R-29)")
            continue
        value = re.split(r"[:：]", s, 1)[1].strip()
        if re.search(r"<[^<>\n]*>", value):
            W.append(f"{prefix}：the build-scope confirmation line still contains <…> placeholder text; replace it with the actual confirmed value before delivery (R-29)")
        elif not value or not any(k in value for k in ("全量", "本批")) or "用户原话" not in value:
            W.append(f"{prefix}：the build-scope confirmation line is incomplete (must be '建库范围确认：全量建库 / 先建本批｜用户原话：“…”'; R-29)")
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
            W.append(f"{pr.path}｜{pr.id}：the Q1 visual presentation form candidates do not list all five categories; missing {'、'.join(lack)}; Q1 is not limited to 2-3 candidates (R-60)")
        style_kw = Q1_STYLE_KEYWORDS
        bad1 = [k for k in style_kw if k in cand1]
        dot1 = re.search(r"(真人实拍|二维动画|三维动画|混合形式|其他动画)\s*[·・]", cand1)
        if bad1:
            W.append(f"{prefix}：Q1 candidates mix in art-style terms ({'、'.join(bad1)}); presentation form and art style must be confirmed separately; do not put finished style bundles into Q1 (R-60)")
        if dot1:
            W.append(f"{prefix}：Q1 candidates contain '{dot1.group(0)}', which looks like a presentation form and art style joined with a middle dot into a finished style bundle; Q1 may list pure forms only (R-60)")
        badsel = [k for k in style_kw if k in sel1]
        dot_sel = re.search(r"(真人实拍|二维动画|三维动画|混合形式|其他动画)\s*[·・]", sel1)
        if dot_sel:
            badsel.append("形式 + 风格拼接")
        if badsel:
            W.append(f"{prefix}：the Q1 user selection includes art style ({sel1}); when the user selects only a presentation form, a separate Q3 must confirm the art style (R-60)")
        if sel1 and not selected_forms(sel1)[0]:
            W.append(f"{prefix}：the Q1 user selection '{sel1}' lacks a standard form name (only a code was written, or none of the five categories is recognizable); write the standard form name and keep any code alongside it (R-29/R-60)")
    for q, dim in (("Q2","aspect ratio"),("Q3","art style"),("Q4","image texture and camera language"),("Q5","color and lighting")):
        ln = lines.get(q, "")
        if not ln:
            continue
        val = confirmation_part(ln, "用户选择")
        if val and not choice_payload(val):
            W.append(f"{prefix}：{q} ({dim}) user selection '{val}' is only a code or lacks a standard value; write the standard name / value (keep any code alongside it; do not write the code only; R-29)")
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
            W.append(f"{prefix}：Q3 art style must state '依赖：Q1=<selected presentation form>', and the dependent form must match the Q1 user selection (R-60)")
        if q1 and form_sel == "三维动画":
            cand3 = confirmation_part(q3, "候选")
            realistic = any(k in cand3 for k in ("半写实","写实数字人","写实 CG","写实CG","写实三维"))
            cartoon = any(k in cand3 for k in ("皮克斯","卡通","国风 3D","国风3D","粘土","毛毡","低多边形","赛璐璐"))
            if not (realistic and cartoon):
                W.append(f"{prefix}：when Q1 selects 三维动画, Q3 candidates must include both cartoon-oriented options (e.g. Pixar-style cartoon 3D / 国风 3D / clay, etc.) and realistic-oriented options (e.g. semi-realistic digital human / realistic CG, etc.); R-60")
        allowed_forms = set()
        if form_sel == "混合形式":
            allowed_forms = set(layer_forms)
        elif form_sel:
            allowed_forms = {form_sel}
        if allowed_forms:
            cand3 = confirmation_part(q3, "候选")
            hits = [f"{k}→{'/'.join(owners)}" for k, owners in style_owner_hits(cand3) if not (set(owners) & allowed_forms)]
            if hits:
                W.append(f"{prefix}：Q3 candidates contain style terms that do not belong to the Q1-selected form '{form_sel}' ({'、'.join(hits)}); candidates may come only from the style table for the Q1-selected form (R-60)")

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
            W.append(f"{path}：inventory table title is not standard ('{sec['raw']}'); write exactly '## 实物盘点表（不导入）' (R-57)")
        if not sec["scope_lines"]:
            W.append(f"{path}：inventory table is missing the '建库范围：…' conclusion line (inventory table #{idx}, title: {sec['title']}); this section must state 全量建库 / 先建本批 / 无需 plus the rationale (R-57)")
            continue
        for s in sec["scope_lines"]:
            value = re.split(r"[:：]", s, 1)[1].strip()
            if re.search(r"<[^<>\n]*>", value):
                W.append(f"{path}：the inventory table build-scope line still contains <…> placeholder text; it must be replaced before delivery (R-57)")
                continue
            if "无需" in value:
                if "依据" not in value:
                    W.append(f"{path}：when the inventory table build scope says '无需', a rationale is required (e.g. no setting list / the list does not cover the whole series; R-57)")
                continue
            if not any(k in value for k in ("全量", "本批")):
                W.append(f"{path}：the inventory table build-scope line must state '全量建库 / 先建本批 / 无需（依据：…）' (R-57)")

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
                W.append(f"{p}：the same inventory table has multiple conflicting build-scope conclusions ({'、'.join(labels)}); each table may have only one scope conclusion (R-57)")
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
            W.append(f"{p}：Project.notes has multiple conflicting build-scope confirmations ({'、'.join(labels)}); each table may have only one scope conclusion (R-29/R-57)")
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
                    W.append(f"{p}：the inventory table build-scope conclusion is '无需', but the Project.notes scope confirmation is '{scope_kind_label(notes_kind)}'; the two contradict each other (R-29/R-57)")
                continue
            if notes_kind is None:
                W.append(f"{p}：the inventory table build-scope conclusion is '{inv_label}', but Project.notes is missing a '建库范围确认：…｜用户原话：…' line (R-29/R-57)")
            elif notes_kind != k:
                W.append(f"{p}：the inventory table build-scope conclusion is '{inv_label}', which is inconsistent with the Project.notes scope confirmation ({scope_kind_label(notes_kind)}) (R-29/R-57)")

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
            E.append(f"{p}：this file defines new assets ({labels}) but lacks '## 实物盘点表（不导入）'; a baseline or supplement pack that defines new assets must include an inventory table (R-57)")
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
                W.append(f"{p}：inventory table #{idx} is missing '三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）' (R-57)")
            norm = text.replace("－", "−").replace("—", "−").replace("–", "−").replace("-", "−").replace(" ", "")
            missd = [x for x in ("说话人−角色","场次地点−场景","剧本实物−道具") if x not in norm]
            if "三类差集" not in text or missd:
                W.append(f"{p}：inventory table #{idx} is missing '三类差集：说话人−角色 / 场次地点−场景 / 剧本实物−道具' (R-57)")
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
                        E.append(f"{p}：the inventory table row '建 {token}' does not give the actual {prefix} ID (inventory table #{idx}, object: {nm}); write '建 {token} → {prefix}_xxx' (R-57)")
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
                        E.append(f"{p}：the inventory table row '建资产变体' does not give the actual TMP ID (inventory table #{idx}, object: {nm}); write '建 Prop → TMP_PROP_xxx（资产变体，由…变化而来）' (R-57)")
        for section, token, prefix in (("Characters","Character","TMP_CHARACTER"), ("Scenes","Scene","TMP_SCENE"), ("Props","Prop","TMP_PROP")):
            own = {o.id for o in objs if o.section == section}
            for pid in sorted(inv_ids[section] - own):
                if pid in all_defined[section]:
                    continue
                row = inv_rows.get((section, pid), "")
                if VARIANT_CHAIN_RE.search(row) or (pending_text and pid in pending_text):
                    W.append(f"{p}：the inventory table row '建 {token}' lists {pid}, but no definition of that object was found in this pack or in any file passed to this run; if it is defined in the same-batch / a later supplement pack, pass that supplement pack to the validator as well (cross-batch pending W; R-57)")
                    continue
                E.append(f"{p}：the inventory table row '建 {token}' lists {pid}, but this pack's {section} does not define that object and no same-batch file defines it either (pack-level reconciliation; R-57)")
            for pid in sorted(own - inv_ids[section]):
                E.append(f"{p}：{pid}, defined in this pack's {section}, does not appear in any inventory table row '建 {token}' (two-way reconciliation between inventory and {section}; R-57)")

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
                E.append(f"{p}｜{o.id}：location_description says '{loc[:40]}' but no scene-merge registration exists; write '场景合并：<原地点>→<TMP_SCENE_ID>｜理由：…' (in Project.notes or an inventory table; R-57)")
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
        W.append(f"scene {sid} is reused by multiple different location_description values ({shown}), but the scene notes do not state '含多个地点 / 空间延续' and there is no scene-merge registration; if different locations are merged, register '场景合并：<原地点>→{sid}｜理由：…' per R-57 (W; only when location texts differ)")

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
        W.append(f"{p}｜object name '{nm}' with inventory disposal '{kind}' is too short (fewer than 2 characters), so it cannot be checked against shot mentions; write the full name / alias (≥2 characters) and recheck, or state its attribution in the relevant shot notes and delete that inventory row, or write '（单字名，放弃机检）' in the disposal column to explicitly waive the check (R-57; advisory only)")
    if not disposed:
        return
    disposed = list(dict.fromkeys(disposed))
    attr_words = ("随角色","场景陈设","不单建","背景","不作锚点","归属")
    # R-57: matching rules match R-58 (Props.name + aliases, length ≥2).
    # An exemption requires equality: the inventory disposal name equals the prop name / alias, and that Prop is exactly the object referenced by this shot's shot_prop / Shot.props;
    # When this shot already references that object, the reference takes precedence (it is not displaced by another longer name in the text). '手机' ≠ '手机屏·招聘'.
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
    # D2: group multiple disposal names of the same prop by Prop ID (when name + alias are each written on a row, report once per shot)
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
                # Equal name / alias hit + that Prop is exactly the object referenced by this shot -> exempt (the reference takes precedence; not displaced by a longer name)
                if pids and (pids & refs):
                    continue
                # Longest name first (R-58): when the text also contains a longer prop name that contains nm, the short name does not count as a mention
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
        shown = "、".join(sids[:8]) + (f" (total {len(sids)} shots)" if len(sids) > 8 else "")
        if b["has_pids"]:
            why = "but a Prop with this name exists and this shot has no matching shot_prop / props reference"
        else:
            why = "but no Prop with this name exists"
        if b["refs"]:
            why += f" (other props referenced by these shots: {'、'.join(sorted(b['refs']))}; they are not this object)"
        W.append(f"{p}｜{sids[0]}：{len(sids)} shot descriptions mention the object '{names_txt}' whose inventory disposal is '{kind}', {why}, and the notes contain no attribution for that object (e.g. {shown}; R-57; fuzzy match, W only)")

def check_variant_record_consistency(per, E, W):
    # Cross-file ownership: a variant mark on an inventory row must not look only at this file's defs (the base is usually in the baseline / an episode)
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
                E.append(f"{p}｜{oid}：an R-53 variant (notes contain '由 TMP_xxx 变化而来' or an inventory row marks it as an asset variant) must be defined in an asset supplement pack (R-54), not in the shared baseline")
        elif has_episode:
            for oid in sorted(variant_ids):
                reported_variant_errors.add((p, oid))
                E.append(f"{p}｜{oid}：an R-53 variant must not be defined in an episode; move it into an asset supplement pack (R-54)")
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
                        mark(rid, "inventory row")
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
                        mark(rid, "pending-later-supplement object list")
                continue
            if not capturing:
                continue
            if (not raw) or raw.startswith(("#", ">", "备注", "说明", "建库范围")):
                capturing = False
                continue
            for rid in re.findall(r"TMP_[A-Z0-9_]+_\d+", VARIANT_CHAIN_RE.sub("", ns)):
                if rid in defs:
                    mark(rid, "pending-later-supplement object list")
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
            W.append(f"{p}｜{oid}：this object is already defined in this pack, but {where} still records it as pending supplement / undefined in the baseline (stale record; R-53/R-57)")
    for (home, rid), srcs in sorted(cross_variant_marks.items()):
        if (home, rid) in reported_variant_errors:
            continue
        role_label = "shared baseline" if file_role.get(home) == "baseline" else "episode"
        src_sorted = sorted(srcs)
        src_txt = "、".join(os.path.basename(q) for q in src_sorted)
        E.append(f"{src_sorted[0]}｜{rid}：an R-53 inventory row ({src_txt}) marks {rid}, defined in the {role_label} ({os.path.basename(home)}), as an asset variant; variants must be defined in an asset supplement pack (R-54), not in the {role_label}")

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
    # A variant may have only one direct base
    by_source = {}
    for p, o, s, t in rels:
        if s:
            by_source.setdefault(s, []).append((p, o.id, t))
    for s, items in sorted(by_source.items()):
        if len(items) > 1:
            desc = "；".join(f"{rid} → {t or 'none'} ({p})" for p, rid, t in items)
            E.append(f"{items[0][0]}｜{s}：a variant may have only one direct base; found {len(items)} asset_variant relations: {desc} (R-53)")
    # Anchor dependency: the direct base must have an anchor
    for p, o, s, t in rels:
        if not t:
            continue
        tgt = objects.get(t, (None, None))[0]
        if tgt is None or tgt.section not in ASSET_SECTIONS:
            continue
        has_anchor = any(x.section == "Prompts" and (x.get("purpose","") or "") == "anchor" and (x.get("owner_biz_id","") or "").strip() == t for x, _ in objects.values())
        if not has_anchor:
            E.append(f"{p}｜{o.id}：the direct base {t} of this asset_variant has no anchor prompt; the variant cannot align with its base (R-36)")
    # Cycles and chain depth: at most 3 objects (base + up to 2 variants) = at most 2 edges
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
            E.append(f"{p0}｜{rid}：asset_variant forms a cycle: {' → '.join(ordered)} → {ordered[0]} (R-53)")
            continue
        if len(path) > VARIANT_MAX_EDGES:
            rid = adj[start][1]
            p0 = adj[start][2]
            E.append(f"{p0}｜{rid}：asset_variant chain exceeds 3 objects (at most 2 edges): {' → '.join(path + [cur])}; its appearance has diverged from the original base, so create a separate object (R-53)")
    # Cross-check notes chains against edges inside the supplement pack (only in the file that defines the variant)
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
                E.append(f"{p}｜{oid}：a variant in the supplement pack is missing its asset_variant relation (source = variant ID, target = direct base ID, relation_type: variant; R-53)")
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
                    E.append(f"{p}｜{oid}：an asset_variant relation exists, but notes do not contain the parent chain '由 TMP_xxx 变化而来，第 N 集起使用' (R-53)")
                elif target_t is not None and not (parents & {target_t}):
                    E.append(f"{p}｜{oid}：the asset_variant target must equal the parent ID in notes '由 TMP_xxx 变化而来' (notes: {' / '.join(sorted(parents))}; edges: {' / '.join(sorted(targets)) or 'none'}; R-53)")
                # When the structure is valid and parent/child match, the anchor should at least intend to align with the base (lenient W; a missing anchor is covered by the R-25 E)
                if target_t is not None and parents and target_t in parents:
                    anchors = [x for x in objs if x.section == "Prompts" and (x.get("purpose","") or "") == "anchor" and (x.get("owner_biz_id","") or "").strip() == oid]
                    if anchors:
                        def aligned_text(c):
                            c = c or ""
                            if target_t in c:
                                return True
                            return ("对齐" in c or "一致" in c) and any(k in c for k in ("本体", "上一级", "原锚点"))
                        if not any(aligned_text(a.get("content","") or "") for a in anchors):
                            W.append(f"{p}｜{oid}：the variant anchor does not state that it aligns with the direct base {target_t}'s anchor (it must contain the target ID, or wording such as '对齐…本体 / 上一级 / 原锚点'; R-53)")
            if len(inv_rows_by_target.get(oid, [])) > 1:
                W.append(f"{p}｜{oid}：the inventory table of this supplement pack lists this variant more than once; merge it into one row (R-57)")
            issue_like = []
            for io in objs:
                if io.section != "Issues" or (io.get("object_biz_id","") or "").strip() != oid:
                    continue
                itext = (io.get("description","") or "") + " " + (io.get("reason","") or "")
                if ("替代" in itext) or VARIANT_CHAIN_RE.search(itext) or (("变体" in itext) and ("R-53" in itext)):
                    issue_like.append((io, itext))
            if len(issue_like) > 1:
                W.append(f"{p}｜{oid}：this variant has multiple Issues describing the replacement relation ({'、'.join(io.id for io, _ in issue_like)}); merge them into one (R-53)")
            rel_targets = {t for _, t in rel_list if t}
            for io, itext in issue_like:
                i_parents = {m.group(1) for m in VARIANT_CHAIN_RE.finditer(itext)}
                if i_parents and rel_targets and not (i_parents & rel_targets):
                    W.append(f"{p}｜{io.id}：the parent ID described by the Issue ({' / '.join(sorted(i_parents))}) does not match the asset_variant target ({' / '.join(sorted(rel_targets))}); check it (R-53)")

def check_variant_effectivity(per, allobj, supplement_paths, W):
    """R-53 variant effective episode (P3, W only): finds variants in Props / Characters / Scenes that are structurally valid and whose notes state a single '第 N 集起使用';
       enabled only when all episodes are supplied (the full Episodes set has episode files and shot episode numbers are resolvable).
       Reports 'variant used early' (M < N, checked for all three types) and 'still using the direct base after the effective episode' (M > N, Props / Scenes only);
       a character costume change is not necessarily a replacement, so base usage after the effective episode is not reported for characters. W is aggregated per file + object and includes shot IDs;
       co-existence in the same episode (M == N), using the base before N, absence after N, flashbacks, etc. are not blocking; W is for manual confirmation.
       When candidate variants exist and at least one episode was supplied but not all episodes are present, emit one light 'check not enabled' W (missing episode numbers compressed into ranges);
       when any episode reference fails to resolve, emit a separate, independent light 'check not enabled' W (listing the files and episode numbers involved); it can appear together with the incomplete-set W;
       pure asset self-checks emit no notice."""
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
    # All episodes supplied: every episode_biz_id in Scripts / SceneOccurrences / Shots must resolve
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
                unresolvable_eps.add(ep or "(empty)")
                continue
            present.add(ep)
            if o.section == "Shots":
                shots.append((p, o, episode_num[ep]))
    missing = known - present
    if unresolvable or missing:
        # Pure asset self-check: emit no noise when no episode at all was supplied in this batch (and no episode reference failed to resolve)
        if not present and not unresolvable:
            return
        # Only list missing episode numbers when at least one episode resolved successfully; when all fail to resolve, do not treat "all missing" as incomplete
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
            count_txt = f" ({len(miss_nums)} episodes in total)" if len(miss_nums) > 1 else ""
            W.append(f"variant effective-episode check not enabled (not run in this batch): episodes are incomplete (declared {len(known)} episodes; this batch is missing episode {miss_txt}{count_txt}); pass the baseline / supplement pack / all episodes and re-check (R-53; advisory only)")
        if unresolvable:
            files_txt = "、".join(sorted(unresolvable_files))
            eps_txt = "、".join(sorted(unresolvable_eps))
            W.append(f"variant effective-episode check not enabled (not run in this batch): some episode references cannot be resolved to Episodes definitions (files: {files_txt}; episode IDs: {eps_txt}); fix episode_biz_id or pass the complete file set and re-check (R-53; advisory only)")
        return
    # Shot references: Characters = Shot.characters ∪ shot_character; Props = Shot.props ∪ shot_prop;
    # Scenes = Shot.scene_biz_id ∪ the scene_biz_id of the owning SceneOccurrence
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
    # First aggregate hits by 'file + object' and include the shot ID list, to avoid flooding from systematic errors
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
                    early_hits.setdefault((p, vid, n, bid), []).append(f"{so.id} (episode {ep})")
            if sec == "Characters":
                # A costume change is not necessarily a replacement: for characters check only 'variant used early', not 'base used after the effective episode'
                continue
            for bid in sorted(refs):
                for vid, n in sorted(base_to_variants.get((sec, bid), [])):
                    if n < ep:
                        stale_hits.setdefault((p, bid, vid, n), []).append(f"{so.id} (episode {ep})")
    for (p, vid, n, bid), sids in sorted(early_hits.items()):
        W.append(f"{p}｜{vid}：the variant notes state '第 {n} 集起使用', but the following shots use the variant early: {'、'.join(sids)}; check whether they should use the direct base {bid} instead, or correct the effective episode in notes (R-53; W only)")
    for (p, bid, vid, n), sids in sorted(stale_hits.items()):
        W.append(f"{p}｜{bid}：variant {vid} (notes state it is used from episode {n}) is already effective, but the following shots still reference the base: {'、'.join(sids)}; if these are flashbacks / special cases, confirm manually and ignore; otherwise switch to the variant (R-53; W only)")

def main(paths):
    E, W = [], []
    # Y2: when the same file (by normalized absolute path) is passed repeatedly, process it once and emit only one W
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
        W.append(f"the same file was passed multiple times and was processed only once ({'、'.join(dup_paths)})")
    for p in paths:
        try:
            read_text(p)
        except Exception as ex:
            print("=" * 68)
            print(f"Error: cannot read file {p}: {ex}")
            print("Confirm the file exists and re-save it as UTF-8, then retry; no validation was run.")
            print("=" * 68)
            return 2
    asset_seen, edges = {}, []
    per = {}
    allobj = {}
    for p in paths:
        objs = parse(p); per[p] = objs
        for o in objs:
            if o.id in allobj:
                E.append(f"duplicate definition of {o.id}: {allobj[o.id][1]} and {p}")
            else:
                allobj[o.id] = (o, p)
    for p in paths:
        if not per.get(p):
            E.append(f"{p}：the file has no recognizable objects (empty file or broken structure); confirm that the correct spec pack files were passed (UTF-8 / GBK)")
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
                label = "'真人实拍'" if "真人实拍" in style else "a high-risk realistic-person form (semi-realistic digital human / realistic CG, etc.)"
                W.append(f"Project｜{pr.id}：visual_style uses {label}, but Project.notes is missing the realistic-person risk notice and a record of the user's informed-consent wording (R-56)")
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
                W.append(f"{p}：the asset supplement pack title / file name is not named per R-54; it must contain '资产补充包' or '补充基线'; its structure (shared objects with no Project / episode objects) has been validated as an asset supplement pack")
            if all(o.section == "Issues" for o in objs):
                supplement_issue_only.add(p)
        # R-55: object headings must be top-level level-3 headings; blockquotes / code fences / wrong levels are not parsed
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
            E.append(f"{p}：object headings have an incorrect level or position and were not recognized by the parser: {'、'.join(dict.fromkeys(bad_heads))}")
        if is_supplement and saw_episode:
            W.append(f"{p}：the asset supplement pack should be imported before all episodes")
        if has_episode:
            saw_episode = True
        episode_hint = bool(re.search(r"第\s*\d+\s*集|TMP_EP_\d+", hint))
        mixed = has_shared and has_episode
        if mixed:
            E.append(f"{p}：the same file mixes baseline and episode content: {', '.join(o.id for o in objs if is_episode_object(o))}")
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
                    E.append(f"{p}：an episode must not define shared objects; split them into an asset supplement pack (R-54)")
                else:
                    E.append(f"{p}：the baseline is missing a Project section")
                mixed = True
                base = False
        else:
            base = False
        file_later = set()
        for o in objs:
            sec = o.section
            if sec not in KNOWN_SECTIONS:
                E.append(f"{p}｜{o.id}：object is in an unknown section '{sec}' (the section name is not in the contract or is misspelled)")
            if not section_ok(sec, o.id):
                E.append(f"{p}｜{o.id}：object type is inconsistent with its section ({sec})")
            # Required fields
            miss = [k for k in REQUIRED.get(sec, ()) if not (o.get(k,"") or "").strip()]
            if miss:
                E.append(f"{p}｜{o.id}：missing required field(s): {'、'.join(miss)}")
            for dup in getattr(o,"duplicate_fields",[]):
                E.append(f"{p}｜{o.id}：field {dup} appears more than once in the same object; the later value overwrites the earlier one")
            for fld,exp_sec in FIELD_TARGET_SECTIONS.items():
                for rid in re.findall(r"TMP_[A-Z0-9_]+", o.get(fld,"") or ""):
                    tgt = allobj.get(rid,(None,))[0]
                    if tgt is not None and tgt.section != exp_sec:
                        E.append(f"{p}｜{o.id}：{fld} references {rid} with the wrong type: expected {SECTION_LABELS[exp_sec]} (actual: {SECTION_LABELS.get(tgt.section,tgt.section)})")
            if sec == "Shots":
                for fld,exp_sec in (("characters","Characters"),("props","Props")):
                    for rid in re.findall(r"TMP_[A-Z0-9_]+", o.get(fld,"") or ""):
                        tgt = allobj.get(rid,(None,))[0]
                        if tgt is not None and tgt.section != exp_sec:
                            E.append(f"{p}｜{o.id}：{fld} may contain only {SECTION_LABELS[exp_sec]} IDs; {rid} is actually {SECTION_LABELS.get(tgt.section,tgt.section)}")
            if sec == "SceneOccurrences":
                tod = (o.get("time_of_day","") or "").strip()
                ie = (o.get("interior_exterior","") or "").strip()
                if tod and tod not in TIME_OF_DAY:
                    E.append(f"{p}｜{o.id}：time_of_day may be only 日 / 夜; got {tod}")
                if ie and ie not in INTERIOR_EXTERIOR:
                    E.append(f"{p}｜{o.id}：interior_exterior may be only 内 / 外; got {ie}")
            if sec == "Shots":
                ss = (o.get("shot_size","") or "").strip()
                if ss and ss not in SHOT_SIZES:
                    E.append(f"{p}｜{o.id}：shot_size may be only 远景 / 大远景 / 全景 / 中全景 / 中景 / 中近景 / 近景 / 特写 / 大特写 / 空镜; got {ss}")
            if real_live and sec == "Prompts" and o.get("purpose") == "shot_image":
                content = o.get("content","") or ""
                notes = o.get("notes","") or ""
                if any(k in content for k in risk_face_kw) and "风险" not in notes:
                    W.append(f"{p}｜{o.id}：the shot_image for a realistic-person shot contains frontal-face composition terms, and notes do not flag the risk or an alternative composition (R-56; vocabulary reminder only; does not guarantee review results)")
            if sec == "Characters":
                vp_lines = [x.strip() for x in (o.get("visual_prompt","") or "").splitlines() if x.strip()]
                if len(vp_lines) < 3:
                    W.append(f"{p}｜{o.id}：the character visual_prompt has fewer than 3 detail lines; this may not be enough to draw")
            if sec == "Shots" and (o.get("duration","") or "").strip():
                dv = safe_float(o.get("duration"))
                if dv is None:
                    E.append(f"{p}｜{o.id}：duration is not a finite number: {o.get('duration')}")
                elif dv <= 0:
                    E.append(f"{p}｜{o.id}：duration must be greater than 0; got {o.get('duration')}")
                elif dv > 15:
                    W.append(f"{p}｜{o.id}：single-shot duration {dv:g} seconds exceeds the 15-second long-shot advisory (W): consider splitting; if it is intentionally a long shot, state the reason in Shot.notes (R-33/R-61)")
            # File role (mixed files get only one dedicated error, avoiding cascading false positives)
            if not mixed and base and is_episode_object(o):
                E.append(f"{p}｜{o.id}：a baseline must not contain {sec}")
            if not mixed and not base and sec in ("Project","Characters","Scenes","Props"):
                E.append(f"{p}｜{o.id}：an episode must not define {sec}")
            if not mixed and not base and o.get("purpose") == "anchor":
                E.append(f"{p}｜{o.id}：an episode must not contain anchor Prompts")
            if sec == "Scripts" and not mixed:
                script_ep = (o.get("episode_biz_id","") or "").strip()
                shot_eps = sorted({x.get("episode_biz_id") for x in objs if x.section == "Shots" and x.get("episode_biz_id")})
                if shot_eps and script_ep not in shot_eps:
                    E.append(f"{p}｜{o.id}：Scripts.episode_biz_id {script_ep} does not match the episode_biz_id values of the shots in this file ({'、'.join(shot_eps)})")
            # Reference closure: nonexistent targets are E; in an episode, references to objects defined later are W (deduped per object)
            file_ids = {x.id for x in objs}
            later_refs = set()
            for k, v in o.fields.items():
                if k.endswith("_biz_id") or k in ("characters","props"):
                    for r in re.findall(r"TMP_[A-Z0-9_]+", v):
                        if r not in ids:
                            E.append(f"{p}｜{o.id}：{k} references a nonexistent {r}")
                        elif not base and not mixed and r not in prior[p] and r not in file_ids:
                            later_refs.add(r)
            file_later |= later_refs
            # Relationships
            if sec == "Relationships":
                kind, s, t = o.get("relation_kind"), o.get("source_biz_id"), o.get("target_biz_id")
                rt = o.get("relation_type")
                if kind and kind not in RELATION_KINDS:
                    E.append(f"{p}｜{o.id}：relation_kind may be only character_relation / asset_reference / asset_variant / shot_character / shot_prop; got {kind}")
                if kind in ("character_relation","shot_character","shot_prop"):
                    exp_src, exp_tgt = RELATION_TYPE_RULES[kind]
                    src_o = allobj.get(s,(None,))[0] if s else None
                    tgt_o = allobj.get(t,(None,))[0] if t else None
                    if src_o is not None and src_o.section != exp_src:
                        E.append(f"{p}｜{o.id}：the source_biz_id of {kind} must reference a {SECTION_LABELS[exp_src]}; {s} is actually a {SECTION_LABELS.get(src_o.section,src_o.section)}")
                    if tgt_o is not None and tgt_o.section != exp_tgt:
                        E.append(f"{p}｜{o.id}：the target_biz_id of {kind} must reference a {SECTION_LABELS[exp_tgt]}; {t} is actually a {SECTION_LABELS.get(tgt_o.section,tgt_o.section)}")
                if kind == "asset_reference":
                    if not mixed and not base:
                        E.append(f"{p}｜{o.id}：asset_reference may be written only in the baseline")
                    if not str(s or "").startswith("TMP_PROP"):
                        E.append(f"{p}｜{o.id}：the asset_reference source must be a prop")
                    if not str(t or "").startswith("TMP_CHARACTER"):
                        E.append(f"{p}｜{o.id}：the asset_reference target must be a character")
                    if rt not in ("face","body"):
                        E.append(f"{p}｜{o.id}：the asset_reference relation_type may be only face / body; got {rt}")
                    if s == t:
                        E.append(f"{p}｜{o.id}：asset_reference is self-referential (source and target are the same)")
                    key = (s, t, rt)
                    if key in asset_seen:
                        E.append(f"{p}｜{o.id}：duplicate asset_reference ({s} → {t}, {rt}); already defined by {asset_seen[key]}")
                    else:
                        asset_seen[key] = o.id
                    edges.append((o.id, s, t, rt))
                if kind == "asset_variant":
                    src_o = allobj.get(s,(None,))[0] if s else None
                    tgt_o = allobj.get(t,(None,))[0] if t else None
                    if not is_supplement:
                        E.append(f"{p}｜{o.id}：asset_variant may be written only in the asset supplement pack that defines the variant; it must not appear in a baseline / episode (R-53/R-54)")
                    local_shared = {x.id for x in objs if x.section in ASSET_SECTIONS}
                    if is_supplement and s and s not in local_shared:
                        E.append(f"{p}｜{o.id}：the asset_variant source (the variant) must be a shared object defined in this supplement pack; {s} is not defined in this pack (R-53)")
                    if rt != "variant":
                        E.append(f"{p}｜{o.id}：the asset_variant relation_type may be only variant; got {rt} (R-53)")
                    if s == t:
                        E.append(f"{p}｜{o.id}：asset_variant is self-referential (source and target are the same; R-53)")
                    if src_o is not None and tgt_o is not None:
                        if src_o.section not in ASSET_SECTIONS or tgt_o.section not in ASSET_SECTIONS or src_o.section != tgt_o.section:
                            E.append(f"{p}｜{o.id}：both ends of asset_variant must be the same type among character / scene / prop; got {s} ({SECTION_LABELS.get(src_o.section,src_o.section)}) → {t} ({SECTION_LABELS.get(tgt_o.section,tgt_o.section)}) (R-53)")
                if kind == "character_relation":
                    if not mixed and not base:
                        E.append(f"{p}｜{o.id}：character_relation may be written only in the baseline")
                    if s == t:
                        E.append(f"{p}｜{o.id}：character_relation is self-referential (source and target are the same)")
                if kind in ("shot_character","shot_prop") and not mixed and base:
                    E.append(f"{p}｜{o.id}：{kind} may be written only in an episode")
    # A5 Prompt type and owner relationship
    for oid,(o,p) in allobj.items():
        if o.section == "Prompts":
            pt, ot = o.get("prompt_type",""), o.get("owner_type","")
            if pt not in ("image","video"):
                E.append(f"{p}｜{oid}：prompt_type may be only image / video; got {pt}")
            if pt == "video" and ot != "shot":
                E.append(f"{p}｜{oid}：a video Prompt may only be attached to a shot; got {ot}")
            if ot and ot not in OWNER_TYPES:
                E.append(f"{p}｜{oid}：owner_type may be only project / episode / character / scene / prop / shot; got {ot}")
            pr = o.get("purpose","")
            if pr and pr not in PROMPT_PURPOSES:
                E.append(f"{p}｜{oid}：purpose may be only anchor / shot_image / shot_video; got {pr}")
            if pr == "shot_image" and ot and ot != "shot":
                E.append(f"{p}｜{oid}：purpose=shot_image may only be attached to a shot; owner_type is currently {ot}")
            if pr == "anchor" and ot and ot not in ("character","scene","prop"):
                E.append(f"{p}｜{oid}：purpose=anchor may only be attached to character / scene / prop; owner_type is currently {ot}")
            if pr == "shot_video" and ot and ot != "shot":
                E.append(f"{p}｜{oid}：purpose=shot_video may only be attached to a shot; owner_type is currently {ot}")
            if pt in ("image","video") and pr in PROMPT_PURPOSES:
                if pr in IMAGE_PURPOSES and pt != "image":
                    E.append(f"{p}｜{oid}：purpose={pr} requires prompt_type=image; got {pt}")
                if pr == "shot_video" and pt != "video":
                    E.append(f"{p}｜{oid}：purpose=shot_video requires prompt_type=video; got {pt}")
            target = allobj.get(o.get("owner_biz_id",""), (None,))[0] if o.get("owner_biz_id") else None
            if target is not None and ot:
                expected = EXPECTED_OWNER_TYPE.get(target.section)
                if expected != ot:
                    E.append(f"{p}｜{oid}：owner_type={ot} does not match the actual type of owner_biz_id {target.id} ({SECTION_LABELS.get(target.section, target.section)})")
    # Scene camera position
    for oid,(o,p) in allobj.items():
        if o.section == "Scenes":
            vp = "\n".join(o.vp())
            if "参考机位：" not in vp or "视角：" not in vp:
                E.append(f"{p}｜{oid}：the scene visual_prompt is missing '参考机位 / 视角'")
            else:
                cam = re.search(r"参考机位：(.+)", vp).group(1).strip()
                if cam not in CAMS:
                    E.append(f"{p}｜{oid}：reference camera position '{cam}' is not in the allowed list")
                ang = re.search(r"视角：(.+)", vp).group(1).strip()
                anchor = [x for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==oid and x[0].get("purpose")=="anchor"]
                for a,_ in anchor:
                    c = a.get("content","")
                    if f"参考机位：{cam}" not in c:
                        E.append(f"{p}｜{oid}：the scene anchor reference camera position does not match visual_prompt (expected {cam})")
                    if ang not in c:
                        E.append(f"{p}｜{oid}：the scene anchor view angle does not match visual_prompt")
        if o.section == "Props":
            vp = o.vp()
            keys = []
            for line in vp:
                if "：" in line: keys.append(line.split("：",1)[0].strip())
            seq = [k for k in keys if k in SIX]
            if len(seq) < 3:
                E.append(f"{p}｜{oid}：the prop visual_prompt has too few of the six core feature categories ({len(seq)} items)")
            if seq != sorted(seq, key=SIX.index):
                E.append(f"{p}｜{oid}：the six prop feature categories are out of order ({ ' / '.join(seq) })")
            bad = [k for k in keys if k not in SIX]
            if bad:
                W.append(f"{p}｜{oid}：the prop visual_prompt contains rows outside the six categories ({'、'.join(bad)})")
            sf = o.get("special_features","")
            if len(sf) > 70:
                W.append(f"{p}｜{oid}：special_features is too long ({len(sf)} characters); keep only one sentence describing the core appearance")
            # R-31: explicit contains_person declaration takes precedence; empty values follow the legacy rule (photo-category name fallback)
            ref = [x[0] for x in allobj.values() if x[0].get("relation_kind")=="asset_reference" and x[0].get("source_biz_id")==oid]
            cp = (o.get("contains_person","") or "").strip()
            if cp and cp not in ("none","unnamed","character"):
                E.append(f"{p}｜{oid}：contains_person has an invalid value: {cp} (only none / unnamed / character are allowed)")
            elif cp == "character":
                if not ref:
                    E.append(f"{p}｜{oid}：contains_person=character but asset_reference is missing")
            elif cp == "none":
                if ref:
                    E.append(f"{p}｜{oid}：contains_person=none but an asset_reference exists")
            elif cp == "unnamed":
                if ref:
                    W.append(f"{p}｜{oid}：contains_person=unnamed but an asset_reference exists; if the image includes an established character, change it to character and add '另含无名者，不作锚点对齐' to notes")
            else:
                cat = (o.get("category","") + o.get("name",""))
                if any(x in cat for x in PHOTO_CATS):
                    said_no = "画面内无人物" in (o.get("notes","") or "")
                    said_unknown = "画面内人物为无名者，无角色锚点" in (o.get("notes","") or "")
                    if not ref and not said_no and not said_unknown:
                        E.append(f"{p}｜{oid}：a photo / screen-display prop is missing asset_reference, and notes contain neither '画面内无人物' nor '画面内人物为无名者，无角色锚点'")
            cat2 = (o.get("category","") or "") + (o.get("name","") or "")
            if any(x in cat2 for x in NON_PHYSICAL_WORDS) and "尺寸 / 比例" not in "\n".join(o.vp()):
                W.append(f"{p}｜{oid}：a non-physical object should not be created as a Prop; if it must appear on screen, instead create the physical medium that carries it (screenshot / list page / printout) and describe the carried content clearly")
            if cp == "none":
                carrier_text = " ".join([o.get("visual_prompt","") or "", o.get("description","") or "", o.get("notes","") or ""])
                if has_person_image(carrier_text):
                    W.append(f"{p}｜{oid}：contains_person=none, but the carrier content positively describes a person image; split it into a separate Prop according to the image content or correct the declaration")
        if o.section in ("Characters","Scenes","Props"):
            anchors = [x[0] for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==oid and x[0].get("purpose")=="anchor"]
            if not anchors:
                E.append(f"{p}｜{oid}：missing an anchor prompt")
            if o.section == "Characters":
                # C4: subject_type value domain (empty = human, not enforced for old packs); non-human character anchors should not use human-specific wording
                st = (o.get("subject_type","") or "").strip()
                if st and st not in ("human","animal","object"):
                    E.append(f"{p}｜{oid}：subject_type has an invalid value: {st} (only human / animal / object are allowed)")
                if not st:
                    label = o.get("identity","") or ""
                    if any(x in label for x in ("猫","狗","鸟","雀","兔","纸人","木偶","傀儡","机器")):
                        W.append(f"{p}｜{oid}：subject_type is empty, but the identity looks like a non-human character; confirm and fill in animal / object")
                for a in anchors:
                    c = a.get("content","")
                    # Structural notice: view layout is generated by the tool for the target view; the anchor should contain only fixed appearance
                    if "三视图" in c and "左下角" in c:
                        W.append(f"{p}｜{oid}：the character anchor still contains legacy view layout (三视图 + 左下角); the tool should generate view layout for the target view")
                    if "头部与肩部入画" in c:
                        W.append(f"{p}｜{oid}：the character anchor still says '头部与肩部入画'; view layout should be generated by the tool for the target view")
                    if st in ("animal","object"):
                        positive_text = re.sub(r"(?:不写|不画|不要写|不要画|禁止|勿写|无)[^。；;，,\n]*", "", c)
                        human_kw = [kw for kw in ("同一张脸","同一发型","同一服装","同一身高","五官","肤质","妆容","脸型","头发") if kw in positive_text]
                        if human_kw:
                            W.append(f"{p}｜{oid}：subject_type={st} but the character anchor contains human-specific wording ({'、'.join(human_kw)}); per R-20, write only fixed features of that type")
            if o.section == "Scenes":
                for a in anchors:
                    for kw in ("材质","光线","比例 / 尺度","一致性"):
                        if kw not in a.get("content",""):
                            E.append(f"{p}｜{oid}：the scene anchor is missing '{kw}'")
                    mm = re.search(r"氛围\s*[：:]\s*([^。；;\n]+)", a.get("content",""))
                    if mm and len(mm.group(1).strip()) < 3:
                        W.append(f"{p}｜{oid}：the scene anchor's atmosphere is less detailed than visual_prompt; add detail")
            if o.section == "Props":
                for a in anchors:
                    for kw in ("光线","视角","比例 / 尺度","一致性"):
                        if kw not in a.get("content",""):
                            E.append(f"{p}｜{oid}：the prop anchor is missing '{kw}'")
        if o.section == "Shots":
            ca = o.get("camera_angle","")
            if "参考机位" in ca or ca in CAMS or re.search(r"机位\s*\d", ca):
                E.append(f"{p}｜{o.id}：camera_angle contains a scene reference camera position; write only the specific shot camera position")
            ca_norm = CAM_ANGLE_SYNONYMS.get(ca, ca)
            if ca and ca_norm not in CAM_ANGLE_WORDS:
                W.append(f"{p}｜{o.id}：camera_angle '{ca}' is not in the suggested vocabulary (平视/略俯/俯视/略仰/仰视/侧后方/越肩/主观视角)")
            cm = o.get("camera_movement","")
            if cm and CAM_MOVE_SYNONYMS.get(cm, cm) not in CAM_MOVES:
                W.append(f"{p}｜{o.id}：camera_movement '{cm}' is not in the suggested vocabulary (固定/横移/推进/后拉/手持/摇/升降/跟拍/变焦)")
            # A2: shot <-> scene occurrence <-> episode
            occ = allobj.get(o.get("scene_occurrence_biz_id"), (None,))[0]
            if occ is not None and occ.section == "SceneOccurrences":
                if o.get("episode_biz_id") and occ.get("episode_biz_id") and o.get("episode_biz_id") != occ.get("episode_biz_id"):
                    E.append(f"{p}｜{o.id}：the shot's episode does not match the scene occurrence's episode")
                if o.get("scene_biz_id") and occ.get("scene_biz_id") and o.get("scene_biz_id") != occ.get("scene_biz_id"):
                    E.append(f"{p}｜{o.id}：the shot's scene does not match the scene occurrence's scene")
            sm = re.match(r"TMP_EP(\d+)_SH\d+", o.id)
            em = re.match(r"TMP_EP_(\d+)$", o.get("episode_biz_id","") or "")
            if sm and em and sm.group(1) != em.group(1):
                E.append(f"{p}｜{o.id}：the shot's episode number does not match episode_biz_id")
            act = o.get("character_action","")
            if re.search(r"镜头\s*(?:摇|移|跟)|镜头[^\n，。；：]{0,8}(?:推近|拉远|推进|后拉|横移|摇镜|移镜|跟拍|环绕|升降|变焦|推镜|拉镜)|(?:环绕|升降)镜头|推近|拉远|摇镜|移镜|跟拍|变焦", act):
                W.append(f"{p}｜{o.id}：character_action appears to contain camera-movement language; the action field should contain only action / expression / temporary state")
            shots_p = [x[0] for x in allobj.values() if x[0].section=="Prompts" and x[0].get("owner_biz_id")==o.id]
            si_count = sum(1 for x in shots_p if x.get("purpose")=="shot_image")
            if si_count == 0:
                E.append(f"{p}｜{o.id}：missing a shot_image prompt")
            if si_count > 1:
                W.append(f"{p}｜{o.id}：this shot has {si_count} shot_image prompts")
        if o.section == "Issues":
            it = (o.get("issue_type","") or "").strip()
            if it and it not in ISSUE_TYPES:
                E.append(f"{p}｜{o.id}：issue_type '{it}' is not an allowed value (only visual_inference / missing_source / extra_role / conflict / other are allowed)")
            ob = o.get("object_biz_id")
            if "推定" in (o.get("description","") + o.get("reason","")) and ob and o.get("object_type") != "project":
                tgt = allobj.get(ob,(None,))[0]
                if tgt and "视觉设定为推定" not in (tgt.get("notes","") or ""):
                    E.append(f"{p}｜{o.id}：{ob}, targeted by a visual-inference Issue, is missing the notes marker '视觉设定为推定，待用户确认'")
        if file_later:
            W.append(f"{p}：references objects defined later in the file: {'、'.join(sorted(file_later))}; check the file order (the supplement pack must come before all episodes)")
    # Shot number continuity / duration
    for p, objs in per.items():
        for eo in objs:
            if eo.section == "Episodes":
                est_raw = (eo.get("estimated_duration","") or "").strip()
                if not est_raw:
                    has_shots = any(x[0].section == "Shots" and x[0].get("episode_biz_id") == eo.id for x in allobj.values())
                    if has_shots:
                        W.append(f"{p}｜{eo.id}：estimated_duration is not filled in; duration was not validated")
                else:
                    est_val = safe_float(est_raw)
                    if est_val is None:
                        E.append(f"{p}｜{eo.id}：estimated_duration is not a finite number: {est_raw}")
                    elif est_val <= 0:
                        E.append(f"{p}｜{eo.id}：estimated_duration must be greater than 0; got {est_raw}")
        if any(o.section == "Project" for o in objs): continue
        shots = [o for o in objs if o.section=="Shots"]
        if shots and not any(o.section == "Scripts" for o in objs):
            E.append(f"{p}：missing a Scripts section (the original script text for this episode is missing)")
        nums = []
        bad_num = False
        for o in shots:
            raw_num = o.get("shot_number")
            if raw_num is None or not str(raw_num).strip():
                bad_num = True
                continue
            n = safe_int(raw_num)
            if n is None:
                E.append(f"{p}｜{o.id}：shot_number is not an integer: {o.get('shot_number')}")
                bad_num = True
            else:
                nums.append(n)
        if not bad_num and nums != list(range(1, len(nums)+1)):
            E.append(f"{p}：shot_number is not the contiguous sequence 1..N")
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
                E.append(f"{p}｜{o.id}：scene_number is not an integer: {o.get('scene_number')}")
                bad_scene = True
            else:
                sn.append(n)
        if not bad_scene and sn != list(range(1, len(sn)+1)):
            W.append(f"{p}：scene_number is not the contiguous sequence 1..N")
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
                W.append(f"{p}：total shot duration {total}s deviates from Episode.estimated_duration {est:g}s by {dev:.1f}, with a threshold of 5 percentage points")
    # Only one Scripts per episode
    scripts_by_ep = {}
    for sid,(so,p) in allobj.items():
        if so.section != "Scripts" or p in mixed_paths: continue
        sep = (so.get("episode_biz_id","") or "").strip()
        if sep in scripts_by_ep:
            E.append(f"{p}｜{sid}：episode {sep} has two Scripts (already {scripts_by_ep[sep]}); each episode may have only one")
        else:
            scripts_by_ep[sep] = sid
    # R-01: episode_number is unique within the project; warn about same-name / near-duplicate names among objects of the same type with different TMP IDs
    ep_numbers = {}
    name_seen = {"Characters": {}, "Scenes": {}, "Props": {}}
    name_norm_seen = {"Characters": {}, "Scenes": {}, "Props": {}}
    name_label = {"Characters": "Character", "Scenes": "Scene", "Props": "Prop"}
    for oid,(o,p) in allobj.items():
        if o.section == "Episodes":
            raw = o.get("episode_number")
            if raw is None or not str(raw).strip():
                continue
            n = safe_int(raw)
            if n is None or n <= 0:
                E.append(f"{p}｜{oid}：episode_number is not a positive integer: {raw}")
            elif n in ep_numbers:
                E.append(f"{p}｜{oid}：episode_number is duplicated within the project: {n} (already {ep_numbers[n]})")
            else:
                ep_numbers[n] = oid
        elif o.section in name_seen:
            nm = (o.get("name","") or "").strip()
            if not nm: continue
            lab = name_label[o.section]
            seen = name_seen[o.section]
            norm_seen = name_norm_seen[o.section]
            if nm in seen:
                W.append(f"{p}｜{oid}：{lab} name '{nm}' duplicates {seen[nm]} (different TMP ID); confirm whether this is a duplicate {lab} or a rename that was not merged")
            else:
                nn = normalize_name(nm)
                prior = norm_seen.get(nn)
                if prior and prior[0] != nm:
                    if o.section == "Props":
                        W.append(f"{p}｜{oid}：{lab} name '{nm}' is nearly identical to {prior[1]} (same after removing spaces / parentheses; different TMP IDs): if they are the same object, merge them; if it is a state-change variant, name it '本体·变化' per R-53 and register '由 TMP_xxx 变化而来' in notes")
                    else:
                        W.append(f"{p}｜{oid}：{lab} name '{nm}' is nearly identical to {prior[1]} (same after removing spaces / parentheses; different TMP IDs); confirm whether they are the same object")
                seen[nm] = oid
                norm_seen.setdefault(nn, (nm, oid))
    # Dependency: a prop references a character -> the character must have an anchor
    for rid, s, t, rt in edges:
        tgt = allobj.get(t, (None,))[0]
        if tgt is not None and tgt.section == "Characters":
            if not any(x[0].section=="Prompts" and x[0].get("owner_biz_id")==t and x[0].get("purpose")=="anchor" for x in allobj.values()):
                E.append(f"Baseline｜{rid}：the asset_reference target {t} has no anchor; the prop cannot obtain a reference image")
    # Dependency: shot characters / props fields <-> shot_* relationships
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
            E.append(f"{p}｜{oid}：the field lists {x}, but the shot_character / shot_prop relationship is missing")
        char_bad = field_leftover(char_raw)
        prop_bad = field_leftover(prop_raw)
        char_has_id = bool(re.search(r"TMP_CHARACTER_\d+", char_raw))
        prop_has_id = bool(re.search(r"TMP_PROP_\d+", prop_raw))
        missing_chars = sorted(x for x in related - listed if x.startswith("TMP_CHARACTER_"))
        missing_props = sorted(x for x in related - listed if x.startswith("TMP_PROP_"))
        missing_other = sorted(x for x in related - listed if x not in missing_chars and x not in missing_props)
        if missing_chars and char_bad:
            if char_has_id:
                W.append(f"{p}｜{oid}：the characters field already contains IDs but also contains non-ID content: '{char_bad}'; there are appearance relationships for {'、'.join(missing_chars)}, but the corresponding IDs are not listed in the field")
            else:
                W.append(f"{p}｜{oid}：the characters field value should be IDs of the form TMP_CHARACTER_ (currently contains non-ID content: '{char_bad}'); there are appearance relationships for {'、'.join(missing_chars)}, but the corresponding IDs are not listed in the field")
        elif missing_chars:
            for x in missing_chars:
                W.append(f"{p}｜{oid}：there is an appearance relationship for {x}, but the characters field does not list it")
        elif char_bad:
            if char_has_id:
                W.append(f"{p}｜{oid}：the characters field already contains IDs but also contains non-ID content: '{char_bad}'; keep only IDs (parenthetical comments after an ID may be kept)")
            else:
                W.append(f"{p}｜{oid}：the characters field value should be IDs of the form TMP_CHARACTER_; it currently contains non-ID content: '{char_bad}'; names cannot replace IDs")
        if missing_props and prop_bad:
            if prop_has_id:
                W.append(f"{p}｜{oid}：the props field already contains IDs but also contains non-ID content: '{prop_bad}'; there are appearance relationships for {'、'.join(missing_props)}, but the corresponding IDs are not listed in the field")
            else:
                W.append(f"{p}｜{oid}：the props field value should be IDs of the form TMP_PROP_ (currently contains non-ID content: '{prop_bad}'); there are appearance relationships for {'、'.join(missing_props)}, but the corresponding IDs are not listed in the field")
        elif missing_props:
            for x in missing_props:
                W.append(f"{p}｜{oid}：there is an appearance relationship for {x}, but the props field does not list it")
        elif prop_bad:
            if prop_has_id:
                W.append(f"{p}｜{oid}：the props field already contains IDs but also contains non-ID content: '{prop_bad}'; keep only IDs (parenthetical comments after an ID may be kept)")
            else:
                W.append(f"{p}｜{oid}：the props field value should be IDs of the form TMP_PROP_; it currently contains non-ID content: '{prop_bad}'; names cannot replace IDs")
        for x in missing_other:
            W.append(f"{p}｜{oid}：there is an appearance relationship for {x}, but neither the characters nor the props field lists it")
    # Props embedded in scene set dressing: report a soft dependency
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
            where = "scene set dressing" if flds == "visual_prompt" else f"Scene {flds}"
            W.append(f"{p}｜{oid}：{where} names the prop {h}, which is a soft dependency — do not describe that prop's recognizable appearance in the scene anchor; define appearance only in the prop anchor, and add shot_prop when it must be clearly visible in a shot")
    # R-58: shots naming known props (full name / aliases, scanning only the two shot description fields; W vocabulary reminder only)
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
            # R-53 variant chain: suppress the base only when the variant's notes explicitly point to the base via '由 TMP_xxx 变化而来' and that variant has a relationship attached.
            if any(parent_of.get(cpid) == pid for cpid in covered):
                continue
            # A notes attribution statement exempts only the named prop, not other props in the whole shot.
            attributed = any(w in notes for w in ("随角色","场景陈设","背景虚化","不作锚点")) and (
                pid in notes or any(nm in notes for nm in names_by_pid.get(pid, set())))
            if attributed: continue
            W.append(f"{p}｜{sid}：the shot description names the known prop {pid}, but the shot_prop relationship is missing and notes contain no attribution for that prop (R-58; name-vocabulary reminder only)")
    # R-27/R-28 reverse W: notes have an inference marker but no inference Issue covers it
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
            W.append(f"{p}｜{oid}：notes are marked '视觉设定为推定', but the pack has no corresponding inference Issue (R-27/R-28)")
    # Placeholder notice: leftover <…> in Prompt.content / Scene.visual_prompt; skip when Project.visual_style itself is still a placeholder, so the template can remain at 0W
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
                    W.append(f"{pr.path}｜{pr.id}：{pyfield} is empty or still placeholder text ({pv.strip() or 'empty'}); it must be replaced with the user-confirmed value before delivery")
        placeholder_re = re.compile(r"<[^<>\n]{1,80}>")
        for oid,(o,p) in allobj.items():
            if o.section == "Prompts":
                if placeholder_re.search(o.get("content","") or ""):
                    W.append(f"{p}｜{oid}：Prompt.content still contains <…> placeholder text; it must be replaced with the user-confirmed value before delivery")
            elif o.section == "Scenes":
                if placeholder_re.search("\n".join(o.vp())):
                    W.append(f"{p}｜{oid}：Scene.visual_prompt still contains <…> placeholder text; it must be replaced with the user-confirmed value before delivery")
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
      # A6 dialogue speaker closure (unmatched E / role-suffix W) / B2 baseline cross-episode contamination (W)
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
                    W.append(f"{p}｜{oid}：dialogue speaker '{sp}' looks like a new character (related to {rel}); confirm whether a separate character is needed (this shot has {n} lines; dialogue-only characters may still be created; write off-screen voice in notes)")
                else:
                    E.append(f"{p}｜{oid}：dialogue speaker '{sp}' is not a defined character (this shot has {n} lines; characters with dialogue must be defined; for pure off-screen voice / narration / broadcast, write notes or use an existing exempt category; R-44)")
        if o.section in ("Characters","Scenes","Props"):
            file_objs = per.get(p, [])
            is_base_file = any(x.section in ("Project","Characters","Scenes","Props") for x in file_objs) and not any(is_episode_object(x) for x in file_objs)
            if is_base_file:
                blob = "\n".join(str(o.get(k,"") or "") for k in ("appearance","clothing","visual_prompt","special_features"))
                if re.search(r"第\s*\d+\s*集", blob):
                    W.append(f"{p}｜{oid}：the baseline configuration contains wording that suggests changes across episodes; an asset variant / supplement pack may be needed")
    # ID Index
    for p in paths:
        if p in supplement_issue_only:
            continue
        idx = id_index(p)
        defs = {o.id for o in per[p]}
        if idx is None:
            W.append(f"{p}：missing ID Index")
        else:
            miss = defs - idx
            if miss: W.append(f"{p}：ID Index omits {len(miss)} object(s) (e.g. {sorted(miss)[0]})")
            extra = idx - ids
            if p in bad_heading_ids:
                extra -= bad_heading_ids[p]
            if extra: W.append(f"{p}：ID Index lists {len(extra)} nonexistent object(s) (e.g. {sorted(extra)[0]})")
    # Statistics
    st = collections.Counter()
    for _, (o,_) in allobj.items(): st[o.section]+=1
    print("=" * 68)
    print("Object counts:", "，".join(f"{k} {v}" for k,v in st.items()))
    print(f"{len(E)} error(s), {len(W)} warning(s)")
    if edges:
        print("Generation order (characters first, then props):")
        for rid, s, t, rt in edges:
            print(f"  {t} anchor → {s} anchor ({rt}, {rid})")
    print("=" * 68)
    for tag, arr in (("E", E), ("W", W)):
        for x in arr: print(f"[{tag}] {x}")
    return 1 if E else 0

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__); sys.exit(2)
    sys.exit(main(sys.argv[1:]))
`
