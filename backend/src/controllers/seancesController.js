import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import { Seance, SEANCE_EXCEPTION_TYPES } from "../models/Seance.js";
import { Formation } from "../models/Formation.js";
import { Salle } from "../models/Salle.js";
import { Inscription } from "../models/Inscription.js";
import { Beneficiaire } from "../models/Beneficiaire.js";
import { User } from "../models/User.js";
import {
    normalizeSeanceColorInput,
    seancePublic,
} from "../utils/seancePublic.js";
import { mergeInscriptionsForSeance } from "../utils/seanceInscriptionsMerge.js";
import { assertSeanceParisSchedule } from "../utils/seanceScheduleParis.js";
import { assertNoRoomOverlap } from "../utils/seanceRoomOverlap.js";
import { applyFormateurSeanceScope } from "../utils/seanceScope.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EMARGEMENT_LOGO_PATH = path.join(
    __dirname,
    "../../assets/emargement/emargement ariane.png",
);

function loadEmargementLogoDataUri() {
    try {
        if (!fs.existsSync(EMARGEMENT_LOGO_PATH)) return null;
        const buf = fs.readFileSync(EMARGEMENT_LOGO_PATH);
        return `data:image/png;base64,${buf.toString("base64")}`;
    } catch {
        return null;
    }
}

function parseDates(startRaw, endRaw) {
    const startDate = new Date(startRaw);
    const endDate = new Date(endRaw);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
        const err = new Error("Dates invalides");
        err.statusCode = 400;
        throw err;
    }
    if (endDate <= startDate) {
        const err = new Error(
            "La date de fin doit être après la date de début",
        );
        err.statusCode = 400;
        throw err;
    }
    return { startDate, endDate };
}

async function assertActiveFormation(formationId) {
    const f = await Formation.findById(formationId);
    if (!f || f.isArchived) {
        const err = new Error("Formation introuvable ou archivée");
        err.statusCode = 400;
        throw err;
    }
}

async function assertActiveSalle(salleId) {
    const s = await Salle.findById(salleId);
    if (!s || s.isArchived) {
        const err = new Error("Salle introuvable ou archivée");
        err.statusCode = 400;
        throw err;
    }
}

function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function listSeances(req, res) {
    const includeArchived =
        req.query.includeArchived === "true" ||
        req.query.includeArchived === "1";
    const filter = {};

    if (req.user.role === "admin") {
        if (!includeArchived) {
            filter.isArchived = false;
        }
    } else {
        filter.isArchived = false;
    }

    const { formationId, q, sort } = req.query;

    let formationFilterId = null;
    if (formationId) {
        if (!mongoose.isValidObjectId(formationId)) {
            return res.status(400).json({ message: "formationId invalide" });
        }
        formationFilterId = formationId;
    }

    if (q && String(q).trim()) {
        const rx = new RegExp(escapeRegex(String(q).trim()), "i");
        const fFilter = { title: rx };
        if (req.user.role !== "admin" || !includeArchived) {
            fFilter.isArchived = false;
        }
        const fIds = await Formation.find(fFilter).select("_id").lean();
        const ids = fIds.map((x) => x._id);
        if (!ids.length) {
            return res.json({ seances: [] });
        }
        if (formationFilterId) {
            const ok = ids.some(
                (x) => x.toString() === formationFilterId.toString(),
            );
            if (!ok) {
                return res.json({ seances: [] });
            }
            filter.formationId = formationFilterId;
        } else {
            filter.formationId = { $in: ids };
        }
    } else if (formationFilterId) {
        filter.formationId = formationFilterId;
    }

    const { period } = req.query;
    const t = new Date();
    if (period === "past") {
        filter.endDate = { $lt: t };
    } else if (period === "upcoming") {
        filter.endDate = { $gte: t };
    }

    await applyFormateurSeanceScope(filter, req.user);

    const sortSpec =
        sort === "startDate_desc" ? { startDate: -1 } : { startDate: 1 };

    const list = await Seance.find(filter)
        .populate({ path: "formationId", select: "title color" })
        .sort(sortSpec)
        .lean();

    const seanceIds = list.map((x) => x._id);
    const formationIds = [
        ...new Set(
            list.map((x) => {
                const fid =
                    x.formationId && typeof x.formationId === "object"
                        ? x.formationId._id
                        : x.formationId;
                return fid?.toString?.() ?? String(fid);
            }),
        ),
    ].filter(Boolean);

    const inscriptionRows =
        seanceIds.length > 0
            ? await Inscription.find({
                  formationId: {
                      $in: formationIds.map(
                          (id) => new mongoose.Types.ObjectId(id),
                      ),
                  },
                  status: { $ne: "annule" },
                  $or: [{ seanceId: { $in: seanceIds } }, { seanceId: null }],
              })
                  .select("formationId seanceId beneficiaireId")
                  .lean()
            : [];

    let rows = list.map((x) => {
        const formationDoc =
            x.formationId && typeof x.formationId === "object"
                ? x.formationId
                : null;
        const title = formationDoc?.title || "";
        const formationColor = formationDoc?.color || "#3B82F6";
        const fid = formationDoc?._id ?? x.formationId;
        const plain = { ...x, formationId: fid };
        const sid = x._id.toString();
        const fidStr = fid?.toString?.() ?? String(fid);
        const relevant = inscriptionRows.filter(
            (row) =>
                row.formationId?.toString() === fidStr &&
                (row.seanceId == null || row.seanceId.toString() === sid),
        );
        const inscriptionCount = mergeInscriptionsForSeance(
            relevant,
            sid,
        ).length;
        return {
            ...seancePublic(plain),
            formationTitle: title || "",
            formationColor,
            inscriptionCount,
        };
    });

    if (sort === "formationTitle") {
        rows = rows.sort((a, b) =>
            a.formationTitle.localeCompare(b.formationTitle, "fr", {
                sensitivity: "base",
            }),
        );
    } else if (sort === "formationTitle_desc") {
        rows = rows.sort((a, b) =>
            b.formationTitle.localeCompare(a.formationTitle, "fr", {
                sensitivity: "base",
            }),
        );
    }

    res.json({ seances: rows });
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export async function getSeanceFeuilleEmargement(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const seance = await Seance.findById(id);
    if (!seance) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    if (req.user.role !== "admin" && seance.isArchived) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    const formation = await Formation.findById(seance.formationId);
    if (!formation || formation.isArchived) {
        return res.status(404).json({ message: "Formation introuvable" });
    }

    if (req.user.role === "formateur") {
        if (formation.trainerId.toString() !== req.user._id.toString()) {
            return res.status(403).json({ message: "Accès refusé" });
        }
    }

    const salle = await Salle.findById(seance.salleId).lean();
    const trainer = await User.findById(formation.trainerId)
        .select("firstName lastName")
        .lean();

    const raw = await Inscription.find({
        formationId: seance.formationId,
        $or: [{ seanceId: seance._id }, { seanceId: null }],
    }).lean();
    const merged = mergeInscriptionsForSeance(raw, seance._id.toString());
    const benIds = merged.map((m) => m.beneficiaireId);
    const bens = await Beneficiaire.find({ _id: { $in: benIds } })
        .sort({ lastName: 1, firstName: 1 })
        .lean();

    const lieu =
        [salle?.location, salle?.name].filter(Boolean).join(" — ") || "—";
    const dateStr = seance.startDate.toLocaleDateString("fr-FR", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Europe/Paris",
    });
    const horaire = `${seance.startDate.toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Paris",
    })} – ${seance.endDate.toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/Paris",
    })}`;
    const trainerName = trainer
        ? `${trainer.firstName} ${trainer.lastName}`
        : "—";

    const rowCount = Math.max(bens.length, 1);
    /* Feuille A4 ~285 mm. Logo plus grand + texte 12px : ~90 mm d’en-tête/pied. */
    const rowMm = Math.max(5.5, Math.min(11, 175 / rowCount));
    const rows = bens
        .map(
            (b) =>
                `<tr style="height:${rowMm}mm"><td>${escapeHtml(b.lastName)} ${escapeHtml(b.firstName)}</td><td></td></tr>`,
        )
        .join("");

    const logoDataUri = loadEmargementLogoDataUri();
    const logoHtml = logoDataUri
        ? `<div class="logo-header"><img src="${logoDataUri}" alt="Ariane Méditerranée" /></div>`
        : "";

    const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Feuille d'émargement</title>
<style>
  @page { size: A4 portrait; margin: 6mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: system-ui, Arial, sans-serif;
    color: #111;
    background: #e5e7eb;
  }
  .sheet {
    width: 198mm;
    height: 285mm;
    margin: 0 auto;
    padding: 3mm 4mm 8mm;
    background: #fff;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .logo-header { margin: 0 0 2mm; text-align: center; }
  .logo-header img {
    display: block;
    margin: 0 auto;
    max-height: 32mm;
    max-width: 100%;
    width: auto;
    height: auto;
    object-fit: contain;
  }
  .kicker { margin: 0; font-size: 12px; color: #4b5563; letter-spacing: 0.02em; }
  h1 { font-size: 16px; line-height: 1.2; margin: 1mm 0 2mm; color: #1e40af; }
  .meta { margin: 0 0 2mm; font-size: 12px; line-height: 1.35; }
  .meta span { margin-right: 10px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #222; padding: 0 5px; text-align: left; font-size: 12px; vertical-align: middle; }
  th { background: #f3f4f6; height: 7mm; font-weight: 650; }
  td:first-child, th:first-child { width: 58%; }
  .muted { color: #6b7280; }
  .foot { margin-top: auto; padding-top: 2mm; font-size: 12px; line-height: 1.35; display: flex; }
  .toolbar { margin: 8px auto; width: 198mm; }
  @media print {
    body { background: #fff; }
    .no-print { display: none !important; }
    .sheet {
      width: auto;
      height: 285mm;
      margin: 0;
      padding: 0;
      box-shadow: none;
    }
    .logo-header img { max-height: 32mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<p class="toolbar no-print"><button type="button" onclick="window.print()">Imprimer</button> <span class="muted">${bens.length} inscrit(s) — une page A4</span></p>
<div class="sheet">
${logoHtml}
<p class="kicker">DIRE 2 — Feuille d'émargement atelier</p>
<h1>${escapeHtml(formation.title)}</h1>
<div class="meta">
  <span><strong>Lieu :</strong> ${escapeHtml(lieu)}</span>
  <span><strong>Date :</strong> ${escapeHtml(dateStr)}</span>
  <span><strong>Horaires :</strong> ${escapeHtml(horaire)}</span>
</div>
<table>
  <thead><tr><th>NOM — PRÉNOM</th><th>Signature / présence</th></tr></thead>
  <tbody>${
      rows ||
      `<tr style="height:${rowMm}mm"><td colspan="2" class="muted">Aucun bénéficiaire inscrit</td></tr>`
  }</tbody>
</table>
<div class="foot">
  <div style="padding-right: 16px;"><strong>Nom prénom formateur :</strong> ${escapeHtml(trainerName)}</div>
  <div><strong>Signature formateur :</strong> ___________________________</div>
</div>
</div>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
}

export async function getSeance(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const x = await Seance.findById(id);
    if (!x) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    if (req.user.role !== "admin" && x.isArchived) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    res.json({ seance: seancePublic(x) });
}

export async function createSeance(req, res) {
    const { formationId, salleId, startDate, endDate, capacity, notes } =
        req.body;

    await assertActiveFormation(formationId);
    await assertActiveSalle(salleId);

    const dates = parseDates(startDate, endDate);
    assertSeanceParisSchedule(dates.startDate, dates.endDate);
    await assertNoRoomOverlap(salleId, dates.startDate, dates.endDate, null);

    const x = await Seance.create({
        formationId,
        salleId,
        startDate: dates.startDate,
        endDate: dates.endDate,
        capacity: capacity != null && capacity !== "" ? Number(capacity) : null,
        notes: notes != null ? String(notes) : "",
        isArchived: false,
    });

    res.status(201).json({ seance: seancePublic(x) });
}

export async function updateSeance(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const x = await Seance.findById(id);
    if (!x) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    const {
        formationId,
        salleId,
        startDate,
        endDate,
        capacity,
        notes,
        isArchived,
        exceptionType,
        exceptionLabel,
        color,
    } = req.body;

    let nextFormationId = x.formationId;
    let nextSalleId = x.salleId;
    let nextStart = x.startDate;
    let nextEnd = x.endDate;

    if (formationId !== undefined) {
        await assertActiveFormation(formationId);
        nextFormationId = formationId;
    }
    if (salleId !== undefined) {
        await assertActiveSalle(salleId);
        nextSalleId = salleId;
    }

    if (startDate !== undefined || endDate !== undefined) {
        const s = startDate !== undefined ? startDate : x.startDate;
        const e = endDate !== undefined ? endDate : x.endDate;
        const dates = parseDates(s, e);
        nextStart = dates.startDate;
        nextEnd = dates.endDate;
    }

    await assertNoRoomOverlap(nextSalleId, nextStart, nextEnd, x._id);
    if (startDate !== undefined || endDate !== undefined) {
        assertSeanceParisSchedule(nextStart, nextEnd);
    }

    x.formationId = nextFormationId;
    x.salleId = nextSalleId;
    x.startDate = nextStart;
    x.endDate = nextEnd;

    if (capacity !== undefined) {
        x.capacity =
            capacity === null || capacity === "" ? null : Number(capacity);
    }
    if (notes !== undefined) x.notes = String(notes);
    if (isArchived !== undefined) x.isArchived = Boolean(isArchived);

    if (exceptionType !== undefined) {
        const t = String(exceptionType);
        if (!SEANCE_EXCEPTION_TYPES.includes(t)) {
            return res.status(400).json({
                message:
                    "Type d’exception invalide (normal, exception, indisponible)",
            });
        }
        x.exceptionType = t;
    }
    if (exceptionLabel !== undefined) {
        x.exceptionLabel = String(exceptionLabel).trim().slice(0, 120);
    }
    if (color !== undefined) {
        x.color = normalizeSeanceColorInput(color, { allowEmpty: true });
    }

    await x.save();
    const fresh = await Seance.findById(x._id);
    res.json({ seance: seancePublic(fresh) });
}

export async function archiveSeance(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const x = await Seance.findByIdAndUpdate(
        id,
        { $set: { isArchived: true } },
        { new: true },
    );
    if (!x) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    res.status(204).send();
}

/**
 * Suppression définitive (page archives) : réservé aux séances déjà archivées.
 * Supprime les inscriptions liées à cette séance (seanceId), pas les inscriptions « toute formation ».
 */
export async function destroySeancePermanent(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const x = await Seance.findById(id);
    if (!x) {
        return res.status(404).json({ message: "Séance introuvable" });
    }

    if (!x.isArchived) {
        return res.status(400).json({
            message:
                "Seules les séances archivées peuvent être supprimées définitivement",
        });
    }

    await Inscription.deleteMany({ seanceId: id });
    await Seance.findByIdAndDelete(id);
    res.status(204).send();
}

/**
 * Marque / démarque l’absence formateur.
 * Si reportBeneficiaires=true à l’activation : reporte les inscrits (créneau précis)
 * vers la prochaine séance non absente de la formation.
 */
export async function setTrainerAbsent(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        return res.status(400).json({ message: "Identifiant invalide" });
    }

    const seance = await Seance.findById(id);
    if (!seance) {
        return res.status(404).json({ message: "Séance introuvable" });
    }
    if (seance.isArchived) {
        return res.status(400).json({
            message: "Impossible de modifier une séance archivée",
        });
    }

    const formation = await Formation.findById(seance.formationId);
    if (!formation || formation.isArchived) {
        return res.status(404).json({ message: "Formation introuvable" });
    }

    if (req.user.role === "formateur") {
        if (formation.trainerId.toString() !== req.user._id.toString()) {
            return res.status(403).json({ message: "Accès refusé" });
        }
    } else if (req.user.role !== "admin") {
        return res.status(403).json({ message: "Accès refusé" });
    }

    const trainerAbsent = Boolean(req.body.trainerAbsent);
    const reportBeneficiaires = Boolean(req.body.reportBeneficiaires);

    let reportedCount = 0;
    let skippedAlreadyOnNext = 0;
    let nextSeanceId = null;
    let nextSeanceStart = null;
    let noNextSeance = false;

    if (trainerAbsent && reportBeneficiaires) {
        const next = await Seance.findOne({
            formationId: seance.formationId,
            isArchived: false,
            trainerAbsent: { $ne: true },
            startDate: { $gt: seance.startDate },
            _id: { $ne: seance._id },
        })
            .sort({ startDate: 1 })
            .lean();

        if (!next) {
            noNextSeance = true;
        } else {
            nextSeanceId = next._id.toString();
            nextSeanceStart = next.startDate.toISOString();

            const specific = await Inscription.find({
                formationId: seance.formationId,
                seanceId: seance._id,
                status: { $ne: "annule" },
            });

            for (const ins of specific) {
                const exists = await Inscription.findOne({
                    beneficiaireId: ins.beneficiaireId,
                    formationId: ins.formationId,
                    seanceId: next._id,
                });
                if (exists) {
                    skippedAlreadyOnNext += 1;
                } else {
                    try {
                        await Inscription.create({
                            beneficiaireId: ins.beneficiaireId,
                            formationId: ins.formationId,
                            seanceId: next._id,
                            status: "inscrit",
                            message: ins.message || "",
                        });
                        reportedCount += 1;
                    } catch (err) {
                        if (err.code === 11000) {
                            skippedAlreadyOnNext += 1;
                        } else {
                            throw err;
                        }
                    }
                }
                ins.status = "annule";
                await ins.save();
            }
        }
    }

    seance.trainerAbsent = trainerAbsent;
    await seance.save();
    const fresh = await Seance.findById(seance._id);

    res.json({
        seance: seancePublic(fresh),
        reportBeneficiaires,
        reportedCount,
        skippedAlreadyOnNext,
        nextSeanceId,
        nextSeanceStart,
        noNextSeance,
    });
}

/**
 * Données pour le calendrier : titre formation + nombre d’inscrits (séance ou inscription « toute formation »).
 */
export async function listCalendarEvents(req, res) {
    const includeArchived =
        req.query.includeArchived === "true" ||
        req.query.includeArchived === "1";
    const agenceRaw = req.query.agence;
    const agence =
        agenceRaw === "strasbourg" || agenceRaw === "jean_moulin"
            ? agenceRaw
            : null;

    const filter = {};

    if (req.user.role === "admin") {
        if (!includeArchived) {
            filter.isArchived = false;
        }
    } else {
        filter.isArchived = false;
    }

    await applyFormateurSeanceScope(filter, req.user);

    const formationColl = Formation.collection.name;
    const inscriptionColl = Inscription.collection.name;
    const salleColl = Salle.collection.name;

    const pipeline = [
        { $match: filter },
        { $sort: { startDate: 1 } },
        {
            $lookup: {
                from: salleColl,
                localField: "salleId",
                foreignField: "_id",
                as: "salle",
            },
        },
        {
            $unwind: {
                path: "$salle",
                preserveNullAndEmptyArrays: true,
            },
        },
        {
            $addFields: {
                salleAgence: { $ifNull: ["$salle.agence", "jean_moulin"] },
            },
        },
        ...(agence ? [{ $match: { salleAgence: agence } }] : []),
        {
            $lookup: {
                from: formationColl,
                localField: "formationId",
                foreignField: "_id",
                as: "formation",
            },
        },
        { $unwind: "$formation" },
        {
            $lookup: {
                from: inscriptionColl,
                let: { fid: "$formationId", sid: "$_id" },
                pipeline: [
                    {
                        $match: {
                            $expr: {
                                $and: [
                                    { $eq: ["$formationId", "$$fid"] },
                                    {
                                        $or: [
                                            { $eq: ["$seanceId", "$$sid"] },
                                            { $eq: ["$seanceId", null] },
                                        ],
                                    },
                                ],
                            },
                        },
                    },
                ],
                as: "insc",
            },
        },
        {
            $project: {
                startDate: 1,
                endDate: 1,
                formationId: 1,
                salleId: 1,
                notes: 1,
                capacity: 1,
                trainerAbsent: 1,
                exceptionType: 1,
                exceptionLabel: 1,
                color: 1,
                formationTitle: "$formation.title",
                formationColor: {
                    $ifNull: ["$formation.color", "#3B82F6"],
                },
                maxCapacity: {
                    $ifNull: ["$capacity", "$formation.capacity"],
                },
                inscriptionCount: { $size: "$insc" },
                salleName: { $ifNull: ["$salle.name", ""] },
                salleAgence: 1,
            },
        },
    ];

    const rows = await Seance.aggregate(pipeline);

    const events = rows.map((r) => {
        const exceptionType = r.exceptionType || "normal";
        const exceptionLabel = (r.exceptionLabel || "").trim();
        const displayTitle = exceptionLabel || r.formationTitle;
        const displayColor =
            r.color ||
            (exceptionType === "indisponible"
                ? "#9CA3AF"
                : r.formationColor || "#3B82F6");
        return {
            id: r._id.toString(),
            startDate: r.startDate.toISOString(),
            endDate: r.endDate.toISOString(),
            formationId: r.formationId.toString(),
            formationTitle: r.formationTitle,
            formationColor: r.formationColor,
            displayTitle,
            displayColor,
            exceptionType,
            exceptionLabel,
            color: r.color || null,
            maxCapacity:
                r.maxCapacity != null && r.maxCapacity !== undefined
                    ? r.maxCapacity
                    : null,
            salleId: r.salleId.toString(),
            salleName: r.salleName || "",
            agence: r.salleAgence || "jean_moulin",
            notes: r.notes || "",
            inscriptionCount: r.inscriptionCount,
            trainerAbsent: Boolean(r.trainerAbsent),
        };
    });

    res.json({ events });
}
