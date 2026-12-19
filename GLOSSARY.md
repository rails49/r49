# r49

The `.r49` layout archive format, and the corpus of archives that follow it. [`FORMAT.md`](FORMAT.md) defines the format.

## Language

### Archive and corpus

**Layout**:
A model railroad, seen from one camera position. An archive holds one. See [FORMAT § `layout`](FORMAT.md#layout).
_Avoid_: scene

**Archive**:
A `.r49` folder holding one layout's manifest, its sensors file if it has sensors, its reference image and its other images under `images/`, each image with its label file if it has one. See [FORMAT § The archive](FORMAT.md#the-archive).
_Avoid_: project, dataset

**Manifest**:
An archive's `manifest.json`: its id, layout, camera and the filename of its reference image. It lists no images. See [FORMAT § The manifest](FORMAT.md#the-manifest).

**Reference image**:
The image at an archive's root that its layout is drawn on: the calibration points, the tracks and the exclusion zones are positions in it. The manifest names it. See [FORMAT § Root](FORMAT.md#root).
_Avoid_: first image

**Label file**:
An image's `<image filename>.json`, beside the image: its labels, checked points and whether it is labeled complete. An image with no label file has no labels. See [FORMAT § Label file](FORMAT.md#label-file).
_Avoid_: annotation file, sidecar

**Sensors file**:
An archive's `sensors.json`, at its root: the layout's sensors. An archive with no sensors has none. See [FORMAT § The sensors file](FORMAT.md#the-sensors-file).

**Dot path**:
A path with a segment that starts with a dot. An archive ignores it. See [FORMAT § The archive](FORMAT.md#the-archive).

**Format**:
The rules every archive follows, independent of any program that reads or writes one. See [FORMAT.md](FORMAT.md).
_Avoid_: schema (for the rules themselves)

**Outside reader**:
A program that reads archives and is not part of this project, such as someone else's model trained on the corpus. See [org ADR-0022](https://github.com/rails49/rails49/blob/main/docs/adr/0022-the-r49-format-is-r49s-and-each-consumer-pins-it.md).
_Avoid_: consumer, classifier

**Corpus**:
The archives contributed to `rails49/r49`, which training draws from. See [README](README.md).

**Held-out list**:
The corpus's list of images that no model of the project trains on, `archives/held-out.txt`. See [FORMAT § Corpus rules](FORMAT.md#corpus-rules).
_Avoid_: test set, held-out set

**Submission**:
An archive a person sends to the corpus in a pull request: a new archive, or an update of one already there. One pull request can carry more than one. See [CONTRIBUTING § Submitting](CONTRIBUTING.md#submitting).

**Update**:
A submission with the same id as an archive already in the corpus. It adds images to that archive, changes the labels of images already there, and can remove an image, whose line in the held-out list goes in the same change. An image the submission leaves out stays in the corpus; removing one is deleting its files.
_Avoid_: resubmission, revision

**Corpus rule**:
A requirement an archive must meet to be accepted into the corpus, beyond the format. See [FORMAT § Corpus rules](FORMAT.md#corpus-rules).

**Reader requirement**:
A condition one reader places on the archives it uses, such as a minimum DPT. See [FORMAT § Reader requirements](FORMAT.md#reader-requirements).

**Recommended DPT**:
The DPT the corpus asks contributors to reach. See [FORMAT § The recommended DPT](FORMAT.md#the-recommended-dpt).

**Image**:
One photograph of the layout in an archive: the reference image, or a file under `images/`. See [FORMAT § The archive](FORMAT.md#the-archive).
_Avoid_: frame (for a stored image; a frame is one picture from the live camera)

**Duplicate image**:
An image whose bytes equal another image's in the corpus.
_Avoid_: copy, repeat

**Placement**:
Where the cars stand in an image. Images with the same placement differ only in light, and across archives also in pose. See [`rails49-r49` § Placements](packages/r49-py/README.md#placements).
_Avoid_: scene, configuration

**Sensor**:
A point on the layout where occupancy must be reported, kept in the sensors file. See [FORMAT § The sensors file](FORMAT.md#the-sensors-file).
_Avoid_: detector, block, marker

**Block**:
In control's words, a stretch of track between two sensors. In an archive, a name in the sensors file's list of blocks: the two sensors `<name>.A` and `<name>.B`, on one track. See [FORMAT § The sensors file](FORMAT.md#the-sensors-file).
_Avoid_: section, segment

**Block length**:
The distance along its track from a block's `A` sensor to its `B` sensor, in whole mm at the reference height. It is computed, never stored, and there is none when the archive is not calibrated or the two sensors do not lie on one track. See [FORMAT § A block's length](FORMAT.md#a-blocks-length).

**Exclusion zone**:
A closed polygon in the reference image, one of any number in an archive, where the picture is not used for training, because the track is hidden, obstructed or badly lit. See [FORMAT § Exclusion zone](FORMAT.md#exclusion-zone).
_Avoid_: mask, ignore region

**Scale**:
The modelling scale of a layout (HO, N, Z, ...), which fixes its ratio to the prototype. See [FORMAT § Scales and gauge](FORMAT.md#scales-and-gauge).

**Prototype**:
The real railway a model represents. See [FORMAT § Scales and gauge](FORMAT.md#scales-and-gauge).

### Tracks

**Track**:
The stored line along the middle of a pair of rails on the layout, as nodes, drawn once per archive and shared by all its images. See [FORMAT § Track](FORMAT.md#track).
_Avoid_: centerline, for the stored line

**Centerline**:
The line along the middle of a pair of rails as an editor draws it, before it is stored.

**Click**:
A point a person marked on the middle of a track, stored with the track as an editor's input. Readers other than the editor ignore it. See [FORMAT § Click](FORMAT.md#click).

**Gap**:
The line between two neighbouring clicks of a track. See [FORMAT § Click](FORMAT.md#click).

**Straight gap**:
A gap the person marked straight, by `straight` on the click that starts it. See [FORMAT § Click](FORMAT.md#click).

**Free gap**:
A gap not marked straight. See [FORMAT § Click](FORMAT.md#click).

**Place**:
Where a point lies along a track: from 0 at its first node to one less than its number of nodes at its last. See [FORMAT § A place on a track](FORMAT.md#a-place-on-a-track).

**Reach**:
How near a track a sensor must be to lie on it: 1.5 track widths, which is 1.5 · DPT image pixels, the reach itself included. See [FORMAT § A block's length](FORMAT.md#a-blocks-length).

**Closed track**:
A track whose first and last nodes lie within the reach of each other. The distance along it is the shorter way round. See [FORMAT § The distance along a track](FORMAT.md#the-distance-along-a-track).
_Avoid_: loop, oval

### Calibration

**Calibration**:
The reference points that fix a layout's DPT. See [FORMAT § `layout.calibration`](FORMAT.md#layoutcalibration).

**Reference point**:
A point given both as an image position and as a layout position in millimetres. See [FORMAT § `layout.calibration`](FORMAT.md#layoutcalibration).
_Avoid_: control point, calibration marker

**Camera height**:
The distance from layout zero up to the camera. See [FORMAT § `layout.calibration`](FORMAT.md#layoutcalibration).

**Reference height**:
The height of the railhead above layout zero; the plane DPT is reported on. See [FORMAT § `layout.calibration`](FORMAT.md#layoutcalibration).

**DPT**:
Dots per track: image pixels per track gauge, measured on the reference plane. See [FORMAT § The calibration fit](FORMAT.md#the-calibration-fit).
_Avoid_: px/mm, resolution

**Residual**:
How far the reference points disagree with the fitted scale, in image pixels. See [FORMAT § Residual](FORMAT.md#residual).

### Labels

**Car**:
One locomotive, coach or wagon on the layout: a unit that can be uncoupled from its neighbours. An articulated set, whose bodies share a bogie and cannot be uncoupled, is one car, even where the photo shows a seam. So is a pair joined by a load that spans both, such as a crane and the wagon that carries its jib. See [FORMAT § Car label](FORMAT.md#car-label).
_Avoid_: vehicle, object, stock (for the thing itself)

**Span**:
The two end points of a car label: the ends of the car's visible part. See [FORMAT § Car label](FORMAT.md#car-label).

**Train**:
Cars whose ends coincide. See [FORMAT § Car label](FORMAT.md#car-label).
_Avoid_: consist

**Coupling**:
The end point two cars in a train share. See [FORMAT § Car label](FORMAT.md#car-label).

**Class**:
A dotted name for what a car is, such as `stock.loco.steam`. See [FORMAT § The vocabulary](FORMAT.md#the-vocabulary).

**Stock**:
The root class, under which every class sits. See [FORMAT § The vocabulary](FORMAT.md#the-vocabulary).

**Vocabulary**:
The tree of classes an author may assign. See [FORMAT § The vocabulary](FORMAT.md#the-vocabulary).
_Avoid_: taxonomy, label set

**Provenance**:
How a car label came to exist: `human`, `proposed` (a model's, accepted as is) or `corrected` (a model's, then edited). See [FORMAT § Car label](FORMAT.md#car-label).

**Checked point**:
A point in an image where a person has asserted, after a model disagreed, that the labels are right. It may carry a reason, one from a short list, for why the model was wrong. See [FORMAT § Label file](FORMAT.md#label-file) and [FORMAT § Checked point reasons](FORMAT.md#checked-point-reasons).

**Labeled complete**:
A person's assertion that no car in an image is unlabeled. See [FORMAT § Label file](FORMAT.md#label-file).
