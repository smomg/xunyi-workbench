// English Guide Package templates for v2.3.9 provisional.
// These templates are entirely in English. All tokens, enum values, record
// labels, anchors, and marker phrases are English and are read literally by
// the English validator; keep them exactly as printed when editing.
// The two exports below are the English baseline and episode format samples
// and are intended to be imported together.

// Build the Markdown code fence without embedding backticks in the raw template.
const CODE_FENCE = String.fromCharCode(96).repeat(3)

export const V23_BASELINE_TEMPLATE_EN = String.raw`# 03 Template - Shared Baseline v2.3.9 provisional (format sample; directly editable)

> **This file is not a script and contains no script content.** Characters, scenes, and props are placeholder examples (Character A, Scene A, Prop A); they only demonstrate how fields are filled in and how anchors are written. When using this template, replace this entire block with your own script materials.
> **Example values must be neutral**: they must not be taken from any character, prop, scene, or visual positioning in a script in production; the test is 10 or more consecutive characters overlapping a field of that project.
> Script text appears only in an episode file's Scripts.content; the baseline never contains the script, scenes, or shots. This sample passes the English validator.
>
> **English validator keyword note:** All tokens, enum values, record labels, anchors, and marker phrases in this English template are English. Keep them exactly as printed; the English validator recognizes them.
>
> **Library scope options (not records):** Library scope: Full library build; Library scope: Build this batch first; Library scope: None needed (basis: ...). When the scope is Full library build or Build this batch first, also write the Library scope confirmation line in Project.notes with the user's exact words, in the form Library scope confirmation: Full library build | User's exact words: "..." or Library scope confirmation: Build this batch first | User's exact words: "...".
>
> **Presentation forms (Q1):** Live action; 2D animation; 3D animation; Other animation (covers stop-motion, paper-cut, shadow puppetry, sand animation, and pixel art); Hybrid. A hybrid is written with its layers, e.g. Hybrid (Live action + 2D animation).
>
> **Anchor and note examples (not imported):** Character consistency: Same face, same hairstyle, same clothing color and style, same height and proportions, consistent accessory placement. Animal consistency: Same species, same fur color / pattern, same build, consistent accessory placement. Object-character consistency: Same outline, same material, same dimensions, same accessories, same state. Costume-change variant: Face, hairstyle, and build align with the original anchor; only clothing style and color change. Non-human character example: subject_type: animal; visual_prompt writes fur / build / accessories and uses the animal consistency phrase; for object, write outline / material / dimensions / accessories and use the object consistency phrase.
>
> **Realistic-person risk notice (R-56):** The project visual_style may use Live action, or a realistic 3D form such as Semi-realistic digital human or Realistic CG. In that case, Project.notes must append the risk record after the visual direction summary, for example: Realistic-person risk notice (YYYY-MM-DD, User's exact words: "Acknowledged. Continue with the Live action style."). The quoted words must be the user's actual statement and must contain an informed-consent word such as Acknowledged, Informed, Continue, or Agree. Recording Acknowledged does not mean the review has passed. Risk topics: live-action risk, realistic-person risk, R-56.
>
> **Asset variant example (not imported; IDs illustrative only):** Asset variants are not defined in this baseline: variant objects, anchors, and asset_variant relationships are written in the asset supplement package (R-53/R-54). A supplement file's title contains the keyword Asset supplement or Baseline supplement, for example "# Asset supplement (batch 02)". A supplement example: TMP_REL_099 / relation_kind: asset_variant / source_biz_id: TMP_PROP_003 (variant) / target_biz_id: TMP_PROP_001 (direct parent) / relation_type: variant. The variant notes carry Direct parent: TMP_PROP_001 and, for a second-level variant, Derived from TMP_PROP_001 for the immediate parent; the effective episode is written as In use from episode 3. Build/disposition wording: create asset variant; variant; asset variant. Pending markers: write to asset supplement; issued in a separate asset supplement; pending asset supplement; pending supplement; pending later supplement; not defined in this baseline. A variant has one outgoing variant edge; self-loops and cycles are forbidden; the total number of objects in a chain must not exceed 3 (parent + at most 2 variants, i.e., at most 2 edges). Variants are defined only in an asset supplement, not in the baseline or episode increments.
>
> **Scene merge example (not imported):** Scene merge: <original location> -> <TMP_SCENE_ID> | Reason: ...
>
> **Aliases example (not imported):** The aliases in this template are placeholder examples. Replace them as needed with the names commonly used for the prop in shots (at least two characters each); if there is nothing to register, delete the line.

## Project
### TMP_PROJECT_001
name: Example Project
project_type: Short drama
description: Example summary: a junior office worker finds a lost photo and returns it to the shop owner on a rainy night.
visual_style: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical.
aspect_ratio: 9:16
language: English
notes: Visual direction summary (2026-01-01, User's exact words: "Use 2D animation with a Japanese cel look, 9:16 vertical, clean digital linework, and cool grey-blue shadows with warm practical lights."): Aspect ratio 9:16; visual presentation form 2D animation; art style Japanese cel; image texture clean digital linework with cinematic framing; color and lighting cool grey-blue shadows with warm practical lights; camera language stable locked-off shots and gentle push-ins.
Visual direction confirmation record (keep every dimension on its own line):
Q1 | Visual presentation form | Question: Which visual presentation form should the series use? | Options: A Live action; B 2D animation; C 3D animation; D Other animation; E Hybrid | User selection: 2D animation | User's exact words: "2D animation, please."
Q2 | Aspect ratio | Question: Which aspect ratio should the series use? | Options: A 9:16; B 16:9; C 1:1; D 4:5; E 2.35:1 | User selection: A 9:16 | User's exact words: "9:16 for a vertical short drama."
Q3 | Art style | Depends on: Q1=2D animation | Question: Which art style should the 2D animation use? | Options: A Japanese cel; B Flat illustration; C Ink wash | User selection: A Japanese cel | User's exact words: "Japanese cel style."
Q4 | Image texture and camera language | Question: What image texture and camera language should the series use? | Options: A Clean digital linework with stable compositions and gentle push-ins; B Soft hand-painted grain with drifting camera movement; C High-contrast graphic textures with locked-off frames | User selection: A Clean digital linework with stable compositions and gentle push-ins | User's exact words: "Clean linework, stable camera, gentle push-ins."
Q5 | Color and lighting | Question: What color palette and lighting should the series use? | Options: A Cool grey-blue shadows with warm practical lights; B High-contrast neon night palette; C Soft pastel daylight | User selection: A Cool grey-blue shadows with warm practical lights | User's exact words: "Cool grey-blue shadows with warm practical lights."
Library scope confirmation: Full library build | User's exact words: "Build the full library from the setting list."

## Inferred items list

| Object | Field | Inferred value | Status |
|---|---|---|---|
| TMP_CHARACTER_002 Character B | appearance / clothing / visual_prompt | Age about 50; short grizzled crew cut; round face; ruddy skin; medium build with a slight stoop; dark grey jacket zipped to the chest; ballpoint pen in the breast pocket. | Pending confirmation |
| TMP_SCENE_001 Scene A | visual_prompt | Contemporary office space; light grey carpet, white walls, metal partitions; rows of office desks, folding chairs, monitors; cool white ceiling light; quiet and tidy; medium open-plan bay. | Pending confirmation |
| TMP_SCENE_002 Scene B | visual_prompt | Contemporary city sidewalk; grey brick wall, concrete pavement, metal railing; street lamp and drain; diffuse daylight; quiet and open; medium width. | Pending confirmation |
| TMP_PROP_001 Prop A | visual_prompt | White PVC card face with rounded corners; approx. 8.6 x 5.4 cm; blue lanyard; card face, metal clip, lanyard; matte laminate; fine scratches along the lower edge. | Pending confirmation |
| TMP_PROP_002 Photo Prop | visual_prompt | Portrait-format photo with square corners; 4-inch, approx. 7.6 x 10.2 cm; color photographic paper with blue base; single sheet with white border; glossy photo paper; cut mark at the top-right corner. | Pending confirmation |

> Status values: Pending confirmation or Confirmed. The sample keeps Pending confirmation; change each row to Confirmed only after the user confirms.

## Physical inventory (not imported)

| Source (episode / scene / original line, or setting list) | Object / physical item | Disposition (including whether it appears on screen) |
|---|---|---|
| Episode 01 / Scene 1 / short original line | Prop A | Create Prop -> TMP_PROP_001; on screen this batch |
| Episode 01 / Scene 1 / short original line | Example item always worn with a character | With character; not created separately; mentioned only |
| Episode 01 / Scene 1 / short original line | Example scene dressing item | Scene dressing; not created separately |
| Setting list props.md | Photo Prop | Create Prop -> TMP_PROP_002; setting confirmed; not on screen this batch |
| Setting list characters.md | Character B | Create Character -> TMP_CHARACTER_002; on screen this batch |
| Setting list characters.md | Character A | Create Character -> TMP_CHARACTER_001; on screen this batch |
| Episode 01 / Scene 1 / short original line | Scene A | Create Scene -> TMP_SCENE_001; on screen this batch |
| Episode 01 / Scene 2 / short original line | Scene B | Create Scene -> TMP_SCENE_002; on screen this batch |

Library scope: Full library build

> On-screen status may be written as appropriate: on screen this batch / mentioned only / setting confirmed; not on screen this batch; every Create row in this table must point to an actual built TMP ID, and no unbuilt placeholder may remain.
> Rewrite the build-scope line according to the actual case; when choosing Full library build or Build this batch first, also write the Library scope confirmation line with the user's exact words in Project.notes.
> Every object defined in Characters / Scenes / Props in this package must have a corresponding build row (Create Character, Create Scene, or Create Prop, followed by an actual TMP ID); every build ID written in the inventory must resolve to a definition in this package or in a supplement of the same batch (reconcile the baseline and supplements separately; the validator reports E).
> Disposition options (not imported): Create Character, Create Scene, and Create Prop rows name an actual TMP ID; With character; not created separately; Scene dressing; not created separately; Do not create with one of these reasons: non-physical, indistinguishable in frame, duplicate record of the same physical item, deleted from script; do not create (listed item).

Coverage check: EP001 action / stage-direction lines 0/0, dialogue 0/0, visible physical items 2/2 (example numbers; replace them with the actual counts for this batch; do not keep placeholders).

Three-way count (listed / script inventory / actually built): Characters 1/1/2; Scenes 0/2/2; Props 2/2/2 (example numbers; replace them with the actual counts for this batch)

Three sets of differences: Speakers minus characters: None; Scene locations minus scenes: None; Script physical items minus props: None

Scene merge: none (if a location_description says Merged or merge, also write the Scene merge registration with the original location, the TMP_SCENE_ID, and the Reason; see the template notes).

Objects pending in later supplements (if any): item name | list source | planned episode (this template has no pending items).

## Episodes
### TMP_EP_001
episode_number: 1
title: Example Episode 1 Title
summary: Example summary: Character A finds a lost photo and returns it to Character B at the shop.
estimated_duration: 12
notes: This sample keeps three shots to demonstrate the format; duration is validated per 02 R-33.

## Characters
### TMP_CHARACTER_001
name: Character A
subject_type: human
gender: Male
age: about 28
identity: Example identity: ordinary office worker
appearance: Example appearance: a slim young man with short black hair, a long face, and a quiet posture.
clothing: Grey hooded sweatshirt with dark trousers.
personality: Quiet and slow to warm up; he looks at the other person once before speaking.
background: Example background: he has worked at the same office for three years.
notes: Example notes: appearance details are taken from the example script; no visual inference is used for this character.
visual_prompt: Hair: fine, soft black hair with a wispy fringe
Face: long face, narrow jaw
Gaze: raises the eyebrows first when looking at someone
Temperament: quiet, slow to warm up
Skin tone: fair, with faint bluish shadows under the eyes
Build: slim, narrow shoulders
Clothing: grey hooded sweatshirt with loose cuffs
Accessories: black braided cord bracelet on the left wrist

### TMP_CHARACTER_002
name: Character B
subject_type: human
gender: Male
age: about 50
identity: Example identity: shop owner
appearance: Example appearance: a medium-built man with a round face, short grey hair, and a slight stoop.
clothing: Dark grey jacket with dark trousers.
personality: Direct and patient; he puts down whatever is in his hands before answering.
background: Example background: he has run the same shop for twenty years.
notes: Visual setting is inferred; awaiting user confirmation. The script gives only his identity and two actions, not his age or appearance; age, hairstyle, face shape, build, and clothing are inferred from identity, era, and visual_style.
visual_prompt: Hair: short, grizzled crew cut
Face: round face
Gaze: level gaze
Temperament: direct, patient
Skin tone: ruddy
Build: medium build, back slightly stooped
Clothing: dark grey jacket, zipper to the chest
Accessories: a ballpoint pen in the breast pocket

## Scenes

> If a piece of set dressing embeds a prop (photos in a cabinet, a journal on a desk), write only Placeholder here and do not write its material, dimensions, or color; the prop's appearance is finalized only in Props (R-37).
> Allowed reference camera positions: Empty shot, Camera 1 Front, Camera 2 Front-left, Camera 3 Front-right, Camera 4 Left, Camera 5 Right, Camera 6 Rear-left, Camera 7 Rear-right, Camera 8 High angle, Camera 9 Low angle. The default is Empty shot.
> The default viewpoint is Eye level, straight-on eye-level view, standard wide-angle, level horizon.
> If a recognizable person image appears in a scene, write Contains a person image; character reference required in the scene notes and record an Issue. If a scene contains multiple locations, write Contains multiple locations or Spatial continuity in the notes; a merged scene records Merged and the Scene merge registration.

### TMP_SCENE_001
name: Scene A
location_type: Interior
description: Example description: an open-plan office that narrows at the document storage area, limiting movement around the desks.
fixed_elements: Light grey carpet, white walls, glass partitions, rows of office desks
lighting: Cool white ceiling light
visual_style: Neutral interior, grey-and-white palette
visual_prompt: Space type and era: Contemporary office space
Materials: Light grey carpet, white walls, metal partitions
Furnishings: Rows of office desks, folding chairs, monitors
Lighting: Cool white ceiling light falling evenly from above
Atmosphere: Quiet, tidy
Scale: Medium open-plan bay, with aisles between desk rows
Reference camera position: Empty shot
Viewpoint: Eye level, straight-on eye-level view, standard wide-angle, level horizon
notes: Visual setting is inferred; awaiting user confirmation. The scene list gives only the space type and action limits; material, furnishings, lighting, and scale are inferred from the era and visual_style. When the script gives no explicit blocking, the reference camera position and viewpoint take the defaults (Empty shot; Eye level, straight-on eye-level view, standard wide-angle, level horizon).

### TMP_SCENE_002
name: Scene B
location_type: Exterior
description: Example description: a sidewalk outside the shop, bounded by a brick wall on one side and the curb on the other.
fixed_elements: Grey brick wall, street lamp, metal railing, drain
lighting: Natural daylight
visual_style: Neutral exterior, grey palette
visual_prompt: Space type and era: Contemporary city sidewalk
Materials: Grey brick wall, concrete pavement, metal railing
Furnishings: Street lamp, drain
Lighting: Diffuse daylight
Atmosphere: Quiet, open
Scale: Medium width, street lamp about two people high
Reference camera position: Empty shot
Viewpoint: Eye level, straight-on eye-level view, standard wide-angle, level horizon
notes: Visual setting is inferred; awaiting user confirmation. The scene list gives only the space type and action limits; material, furnishings, lighting, and scale are inferred from the era and visual_style. When the script gives no explicit blocking, the reference camera position and viewpoint take the defaults (Empty shot; Eye level, straight-on eye-level view, standard wide-angle, level horizon).

## Props

> Prop person boundary examples (not imported): People: the referenced character appears in the image, with facial features following the character anchor; only that character appears. (contains_person: character); People: an unnamed person appears in the image; no character anchor applies. (contains_person: unnamed); People: no person appears in the image. (contains_person: none).
> Prop consistency: Materials, dimensions, and signs of wear unchanged; only usage state changes; the prop is the subject, solid-color surface, and the frame contains only the prop.

### TMP_PROP_001
name: Prop A
aliases: Alias-One, Alias-Two
category: Ordinary prop
contains_person: none
description: Example description: an employee ID card carried by Character A; it establishes where Character A works and is used as a visual comparison in the story.
special_features: White PVC card, blue lanyard, fine scratches at the lower edge.
visual_prompt: Shape / outline: rectangular card face, rounded corners
Size / proportions: approx. 8.6 x 5.4 cm
Material / color: white PVC card face, blue lanyard
Structure / parts: card face, metal clip, lanyard
Surface finish / texture: matte laminate over the card face
Condition / signs of use: fine scratches along the lower edge
notes: Visual setting is inferred; awaiting user confirmation. The script states only the use; material, dimensions, and wear are inferred from the era and visual_style.

### TMP_PROP_002
name: Photo Prop
category: Photo
contains_person: character
description: Example description: a photo of Character A, used to demonstrate that a person in the prop image requires an asset_reference; this line states only the origin and use.
special_features: 4-inch upright photo, blue base, white border, top-right cut.
visual_prompt: Shape / outline: portrait-format rectangular photo with square corners
Size / proportions: 4-inch, approx. 7.6 x 10.2 cm
Material / color: color photographic paper, blue base
Structure / parts: single sheet of photo paper, white border
Surface finish / texture: glossy photo paper
Condition / signs of use: cut mark at the top-right corner
notes: Visual setting is inferred; awaiting user confirmation. The person in the photo is Character A themselves, see TMP_REL_002; setting confirmed; not on screen this batch.

## Prompts

> Anchor prompts write only the fixed appearance / fixed space / the prop itself; view layouts such as character sheets / three-views / face close-ups are generated by the tool's view templates and are not written into the anchor.

### TMP_PROMPT_001
owner_type: character
owner_biz_id: TMP_CHARACTER_001
prompt_type: image
purpose: anchor
content: Character anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Character A, about 28, ordinary office worker. Hair: fine, soft black hair with a wispy fringe; Face: long face, narrow jaw; Gaze: raises the eyebrows first when looking at someone; Temperament: quiet, slow to warm up; Skin tone: fair, with faint bluish shadows under the eyes; Build: slim, narrow shoulders; Clothing: grey hooded sweatshirt with loose cuffs; Accessories: black braided cord bracelet on the left wrist. Same face, same hairstyle, same clothing color and style, same height and proportions, consistent accessory placement. Do not smooth or beautify the skin; strictly align with visual_prompt and treat it as the sole appearance baseline for the entire series.

### TMP_PROMPT_002
owner_type: character
owner_biz_id: TMP_CHARACTER_002
prompt_type: image
purpose: anchor
content: Character anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Character B, about 50, shop owner. Hair: short, grizzled crew cut; Face: round face; Gaze: level gaze; Temperament: direct, patient; Skin tone: ruddy; Build: medium build, back slightly stooped; Clothing: dark grey jacket zipped to the chest; Accessories: a ballpoint pen in the breast pocket. (Visual setting is inferred; awaiting user confirmation.) Same face, same hairstyle, same clothing color and style, same height and proportions, consistent accessory placement. Strictly align with visual_prompt.

### TMP_PROMPT_003
owner_type: scene
owner_biz_id: TMP_SCENE_001
prompt_type: image
purpose: anchor
content: Scene anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Scene A, Interior. Materials: light grey carpet, white walls, metal partitions. Furnishings: rows of office desks, folding chairs, monitors. Lighting: cool white ceiling light falling evenly from above. Atmosphere: quiet, tidy. Reference camera position: Empty shot. Viewpoint: Eye level, straight-on eye-level view, standard wide-angle, level horizon. Scale: medium open-plan bay, with aisles between desk rows. Consistency: Fixed space, fixed furnishings, materials, lighting, and scale unchanged; only camera position and viewpoint change. Fixed space, fixed furnishings, materials, lighting, and scale are finalized per visual_prompt; when the camera position changes, only the Viewpoint changes, not the Materials or Furnishings.

### TMP_PROMPT_004
owner_type: scene
owner_biz_id: TMP_SCENE_002
prompt_type: image
purpose: anchor
content: Scene anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Scene B, Exterior. Materials: grey brick wall, concrete pavement, metal railing. Furnishings: street lamp, drain. Lighting: diffuse daylight. Atmosphere: quiet, open. Reference camera position: Empty shot. Viewpoint: Eye level, straight-on eye-level view, standard wide-angle, level horizon. Scale: medium width, street lamp about two people high. Consistency: Fixed space, fixed furnishings, materials, lighting, and scale unchanged; only camera position and viewpoint change. Fixed space, fixed furnishings, materials, lighting, and scale are finalized per visual_prompt; when the camera position changes, only the Viewpoint changes, not the Materials or Furnishings.

### TMP_PROMPT_005
owner_type: prop
owner_biz_id: TMP_PROP_001
prompt_type: image
purpose: anchor
content: Prop anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Prop A. Core features: Shape / outline: rectangular card face, rounded corners; Size / proportions: approx. 8.6 x 5.4 cm; Material / color: white PVC card face, blue lanyard; Structure / parts: card face, metal clip, lanyard; Surface finish / texture: matte laminate over the card face; Condition / signs of use: fine scratches along the lower edge. Lighting: soft natural light from the upper side, no glare, not overexposed. Viewpoint: 45-degree overhead shot of the whole item; the subject fills two-thirds of the frame. Scale: matches the real dimensions, with a hand for scale. Consistency: Materials, dimensions, and signs of wear unchanged; only usage state changes; the prop is the subject, solid-color surface, and the frame contains only the prop. People: no person appears in the image.

### TMP_PROMPT_006
owner_type: prop
owner_biz_id: TMP_PROP_002
prompt_type: image
purpose: anchor
content: Prop anchor: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Photo Prop, Photo category, contains the character image of Character A (TMP_CHARACTER_001). People: the referenced character appears in the image, with facial features following the character anchor; only that character appears. Core features: Shape / outline: portrait-format rectangular photo with square corners; Size / proportions: 4-inch, approx. 7.6 x 10.2 cm; Material / color: color photographic paper, blue base; Structure / parts: single sheet of photo paper, white border; Surface finish / texture: glossy photo paper; Condition / signs of use: cut mark at the top-right corner. Lighting: soft top light, avoiding glare on the photo paper. Viewpoint: frontal view, all four edges fully in frame. Scale: true 4-inch size, with fingers for scale. Consistency: Materials, dimensions, and signs of wear unchanged; only usage state changes; the prop is the subject, solid-color surface, and the frame contains only the prop. The facial features of the portrait match the Character A anchor; wear and cut marks stay in the same positions.

## Relationships

### TMP_REL_001
relation_kind: character_relation
source_biz_id: TMP_CHARACTER_001
target_biz_id: TMP_CHARACTER_002
relation_type: Colleagues
description: Example description: one sentence stating the factual relationship between the two in the script; do not write speculation.

## Relationships

> Check a prop's contains_person first to see whether a person appears in its image: character requires an asset_reference; none / unnamed do not create a reference. When legacy data omits contains_person, the old rule applies: props in the categories Photo, Album, Poster, Certificate, Screen, Portrait, Group photo must choose one of three: create an asset_reference, or write No people in the image in the prop notes, or write Unnamed person in the image; no character anchor in the prop notes.

### TMP_REL_002
relation_kind: asset_reference
source_biz_id: TMP_PROP_002
target_biz_id: TMP_CHARACTER_001
relation_type: face
description: Example description: the portrait in the photo is Character A themselves; generating the image must include their face reference.

## Issues

### TMP_ISSUE_001
object_type: project
object_biz_id: TMP_PROJECT_001
issue_type: visual_inference
description: Example (batch inference): Character B (1 character-appearance item), Scene A / Scene B (2 scene-material items), Prop A / Photo Prop (2 prop-appearance items); the script does not state any of them.
reason: The script gives only identity, function, and action; it does not state hairstyle, face shape, skin tone, build, clothing, materials, dimensions, or wear. These are inferred from identity, age, occupation, era, and visual_style.
field_path: appearance / clothing / visual_prompt (1 character, 2 scenes, 2 props)
ai_suggestion: See the Inferred items list at the top of this file; one confirmation sentence from the user finalizes the whole table.

## ID Index (not imported; for reference in the next round)

| Type | TMP ID | Name | Defined in |
|---|---|---|---|
| Project | TMP_PROJECT_001 | Example Project | Baseline |
| Episode | TMP_EP_001 | Example Episode 1 Title | Baseline |
| Character | TMP_CHARACTER_001 | Character A | Baseline |
| Character | TMP_CHARACTER_002 | Character B | Baseline |
| Scene | TMP_SCENE_001 | Scene A | Baseline |
| Scene | TMP_SCENE_002 | Scene B | Baseline |
| Prop | TMP_PROP_001 | Prop A | Baseline |
| Prop | TMP_PROP_002 | Photo Prop | Baseline (depends on TMP_CHARACTER_001, face) |
| Prompt | TMP_PROMPT_001 | Anchor for Character A | Baseline |
| Prompt | TMP_PROMPT_002 | Anchor for Character B | Baseline |
| Prompt | TMP_PROMPT_003 | Anchor for Scene A | Baseline |
| Prompt | TMP_PROMPT_004 | Anchor for Scene B | Baseline |
| Prompt | TMP_PROMPT_005 | Anchor for Prop A | Baseline |
| Prompt | TMP_PROMPT_006 | Anchor for Photo Prop | Baseline |
| Relationship | TMP_REL_001 | Character A - Character B | Baseline |
| Relationship | TMP_REL_002 | Photo Prop -> Character A (face) | Baseline |
| Issue | TMP_ISSUE_001 | Visual inference (batch) | Baseline |

> A supplement may carry an Issues section (only to explain variant replacement relationships, etc.): the section name is Issues, the object type is Issue, and the fields are description / field_path / object_type.
`

export const V23_EPISODE_TEMPLATE_EN = String.raw`# 04 Template - Episode v2.3.9 provisional (format sample; directly editable)

> **This file is a format sample and contains no real script** (Character A and Scene A are placeholders). The original script text goes only in Scripts.content; paste it as a > blockquote in one piece, without rewriting or deleting anything.
> Import the 03 baseline first, then this file. This sample passes the English validator.
>
> **English validator keyword note:** All tokens, enum values, record labels, anchors, and marker phrases in this English template are English. Keep them exactly as printed; the English validator recognizes them.

# Baseline objects referenced by this episode: TMP_EP_001, TMP_CHARACTER_001, TMP_CHARACTER_002, TMP_SCENE_001, TMP_SCENE_002, TMP_PROP_001
# This episode does not define: Project / Characters / Scenes / Props / anchor Prompts / character_relation / asset_reference / asset_variant

> Live action (R-56): review looks at the realistic face in the final image; neither composition nor prompt can guarantee approval. Prefer switching the video model or using a stylized form; if the user insists on Live action, shot_image may use positive low-risk treatments such as back to camera / rear three-quarter / over-the-shoulder / half-profile / wide shot / shallow depth of field / film grain / occlusion / low resolution; these only reduce the probability.
>
> Do not silently change the story for high-risk shots such as a frontal close-up; mark the risk and alternative compositions in the shot_image notes (for a field example, see TMP_PROMPT_007).
>
> Shot granularity (R-61): one shot carries only one continuous action unit or one dialogue turn; first estimate pacing from the dialogue seconds table, then cut shots; do not cut shots by character-count proportions or linearly normalize to the target duration. A single shot over 15 seconds reports W; split it or state the long-shot reason in Shot.notes.

## Scripts
### TMP_SCRIPT_001
episode_biz_id: TMP_EP_001
title: Example Episode 1
content_format: markdown
source_name: EP001.md
notes: The original text is kept complete, with no dialogue deleted and no scenes merged; when the original text contains its own level-three headings, embed them uniformly in a blockquote so they do not conflict with object headings.
content:
> Example: paste the full original script text for this episode here.
>
> Keep scene headings, action descriptions, dialogue, and narration exactly as written; do not change a word or delete a sentence.
>
> Character A: This is a dialogue placeholder.
>
> Character B: This is also a dialogue placeholder.

## SceneOccurrences
### TMP_EP001_OCC001
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_001
scene_number: 1
name: Example Scene 1
time_of_day: Night
interior_exterior: Interior
location_description: Office open-plan bay

### TMP_EP001_OCC002
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_002
scene_number: 2
name: Example Scene 2
time_of_day: Day
interior_exterior: Exterior
location_description: City sidewalk

## Dialogue seconds table (not imported)

| Shot number | Scene | Speaker | Dialogue (original) | Word count | Estimated seconds |
|---|---|---|---|---|---|
| TMP_EP001_SH001 | 1 | Character A | This is a dialogue placeholder. | 5 | 2.0 |

> Before cutting shots, estimate dialogue seconds sentence by sentence (English dialogue is about 2-3 words per second; for pacing reference only, the validator does not judge it); deliver the Episode 01 sample first to confirm pacing, then batch-produce the remaining episodes.

## Shots

> camera_angle writes only the specific shot's camera position; the scene reference camera position is in the baseline scene visual_prompt and scene anchor, and is not repeated in this file.
>
> Allowed shot_size values: Extreme long shot, Long shot, Full shot, Medium full shot, Medium shot, Medium close-up, Close shot, Close-up, Extreme close-up, Empty shot.
> Allowed camera_angle values: Eye-level, Slightly high angle, High angle, Slightly low angle, Low angle, Rear three-quarter view, Over-the-shoulder, Point of view (POV).
> Allowed camera_movement values: Fixed, Lateral track, Push in, Pull out, Handheld, Pan, Crane up/down, Tracking shot, Zoom.
> Allowed time_of_day values: Day, Night. Allowed interior_exterior values: Interior, Exterior.
>
> Minor shot notes example (not imported): write a non-dialogue sound in Shot.notes as Sound effect: a door closing, once, 0.5 seconds; write unnamed extras as Unnamed extras: 2 passers-by (no dialogue, no fixed identity, no recurrence); for sign language, put (Sign language) at the start of the dialogue line. Non-physical items applies only to information, sound, and concepts; physical carriers can still be Props.

### TMP_EP001_SH001
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 1
shot_description: Example: write only what is visible in the image (who, where, action, state).
shot_size: Medium shot
camera_angle: Eye-level
camera_movement: Push in
character_action: Example: action and expression; write this shot's temporary state (sweat, wet, red eyes); do not write camera language.
dialogue: Character A: This is a dialogue placeholder.
duration: 4.5
characters: TMP_CHARACTER_001, TMP_CHARACTER_002
notes: Risk: a frontal face may be judged as a realistic live-action person; Alternative composition: over-the-shoulder / profile / back view / change video model.

### TMP_EP001_SH002
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 2
shot_description: Example: prop close-up - an employee ID badge lies face up on the table, someone's fingers rest beside it.
shot_size: Close-up
camera_angle: Slightly high angle
camera_movement: Fixed
character_action: Example: fingertips turn the badge over, then stop; the printed details stay visible.
duration: 3.5
characters: TMP_CHARACTER_002
props: TMP_PROP_001

### TMP_EP001_SH003
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC002
scene_biz_id: TMP_SCENE_002
shot_number: 3
shot_description: Example: in the exterior space a character walks somewhere and stops, looks back, or is drawn to something.
shot_size: Full shot
camera_angle: Slightly low angle
camera_movement: Fixed
character_action: Example: stops at the edge of the street lamp, glances back once, lips move without a sound.
duration: 4
characters: TMP_CHARACTER_001

## Prompts

### TMP_PROMPT_007
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: image
purpose: shot_image
content: Shot image: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Medium shot, Eye-level, Push in. Example: write the image of this shot - who is where, what is in their hand, what is on the table. Character appearance follows the TMP_CHARACTER_001 and TMP_CHARACTER_002 anchors; this shot adds only temporary state (clothes wet, hair stuck to the forehead, sweat on the face). Composition: state the subject's position and the direction of negative space. Lighting: state the key-light direction and the warm/cool relationship. Do not change the hairstyle, face shape, or clothing style from the anchors; do not add new set dressing.
notes: Risk: a frontal face may be judged as a realistic live-action person; Alternative composition: over-the-shoulder / profile / back view / change video model.

### TMP_PROMPT_008
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: video
purpose: shot_video
content: Shot video: Continue from the same image. Example: state the duration, action changes, whether the shot tightens, and whether the camera position moves; write only movements already decided (e.g., a push-in without pan or tilt); lighting and character appearance follow the anchors; do not add new elements. (video is optional; delete the whole entry if it is not needed.)

### TMP_PROMPT_009
owner_type: shot
owner_biz_id: TMP_EP001_SH002
prompt_type: image
purpose: shot_image
content: Shot image: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Close-up, Slightly high angle, Fixed. Example: an image of the prop and the hand; the prop follows the TMP_PROP_001 anchor; this shot adds only the usage state (a fine scratch along the lower edge of the card). Composition: the prop occupies the lower part of the frame; the hand enters from the upper right. Lighting: the key light cuts across at an angle; the material texture is clear and there is no glare. The character appears only as a hand and forearm; appearance follows the TMP_CHARACTER_002 anchor.

### TMP_PROMPT_010
owner_type: shot
owner_biz_id: TMP_EP001_SH003
prompt_type: image
purpose: shot_image
content: Shot image: 2D animation; Japanese cel; clean digital linework with cinematic framing; cool grey-blue shadows with warm practical lights; 9:16 vertical; Full shot, Slightly low angle, Fixed. Example: the character's position and movement in the space. Character appearance follows the TMP_CHARACTER_001 anchor; this shot adds only temporary state (hair wet from rain, water on the shoes). Composition: the character is toward the lower right, with depth left open on the left. Lighting: state the key light, ambient light, and warm/cool contrast.

## Relationships

> Episode files write only shot_character / shot_prop; character_relation and asset_reference are in the baseline and are only referenced; asset_variant is written in the asset supplement package, not in this episode.

### TMP_REL_003
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_001
relation_type: appears
description: Character A appears in this shot.

### TMP_REL_004
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_002
relation_type: appears
description: Character B appears in this shot.

### TMP_REL_005
relation_kind: shot_character
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_CHARACTER_002
relation_type: appears
description: Character B's hand enters the frame in this shot.

### TMP_REL_006
relation_kind: shot_prop
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_PROP_001
relation_type: appears
description: Prop A is on the table in this shot.

### TMP_REL_007
relation_kind: shot_character
source_biz_id: TMP_EP001_SH003
target_biz_id: TMP_CHARACTER_001
relation_type: appears
description: Character A appears in this shot.

## ID Index (not imported; for reference in the next round)

| Type | TMP ID | Name | Defined in |
|---|---|---|---|
| Episode | TMP_EP_001 | Example Episode 1 | Baseline, Referenced only |
| Character | TMP_CHARACTER_001 | Character A | Baseline, Referenced only |
| Character | TMP_CHARACTER_002 | Character B | Baseline, Referenced only |
| Scene | TMP_SCENE_001 | Scene A | Baseline, Referenced only |
| Scene | TMP_SCENE_002 | Scene B | Baseline, Referenced only |
| Prop | TMP_PROP_001 | Prop A | Baseline, Referenced only |
| Prop | TMP_PROP_002 | Photo Prop | Baseline, Referenced only (does not appear in this episode) |
| Script | TMP_SCRIPT_001 | Example Episode 1 Script | Episode 1 |
| SceneOccurrence | TMP_EP001_OCC001 | Example Scene 1 | Episode 1 |
| SceneOccurrence | TMP_EP001_OCC002 | Example Scene 2 | Episode 1 |
| Shot | TMP_EP001_SH001 | Example front shot | Episode 1 |
| Shot | TMP_EP001_SH002 | Example prop close-up | Episode 1 |
| Shot | TMP_EP001_SH003 | Example exterior wide shot | Episode 1 |
| Prompt | TMP_PROMPT_007 | SH001 still image | Episode 1 |
| Prompt | TMP_PROMPT_008 | SH001 video | Episode 1 |
| Prompt | TMP_PROMPT_009 | SH002 still image | Episode 1 |
| Prompt | TMP_PROMPT_010 | SH003 still image | Episode 1 |
| Relationship | TMP_REL_003 | SH001 -> Character A (appears) | Episode 1 |
| Relationship | TMP_REL_004 | SH001 -> Character B (appears) | Episode 1 |
| Relationship | TMP_REL_005 | SH002 -> Character B (appears) | Episode 1 |
| Relationship | TMP_REL_006 | SH002 -> Prop A (appears) | Episode 1 |
| Relationship | TMP_REL_007 | SH003 -> Character A (appears) | Episode 1 |

---

${CODE_FENCE}markdown
# Appendix: Writing new-episode metadata in Pattern B (only when one file per episode; example, not imported)

When the baseline was imported in the previous round and this round supplies only Episode 2, the Episode may be first defined in this episode's file, and only once; after it is defined, other files only reference it.

## Episodes
### Example: TMP_EP_002
episode_number: 2
title: Example Episode 2 Title
summary: Example summary
estimated_duration: 12
notes: Pattern B first defined in this episode file; the baseline does not repeat it.

Also write "Episode | TMP_EP_002 | Example Episode 2 | Episode 2" in the ID Index. Do not define it once in each of the two files.
${CODE_FENCE}
`
