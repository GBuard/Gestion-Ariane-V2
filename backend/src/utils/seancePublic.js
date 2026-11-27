function expandShortHexColor(s) {
    const h = s.slice(1);
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
}

/**
 * @param {unknown} raw
 * @param {{ allowEmpty?: boolean }} [opts]
 * @returns {string|null}
 */
export function normalizeSeanceColorInput(raw, opts = {}) {
    const allowEmpty = opts.allowEmpty !== false;
    if (raw == null || raw === "") {
        if (allowEmpty) return null;
        return "#3B82F6";
    }
    const s = String(raw).trim();
    if (!/^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(s)) {
        const err = new Error("Couleur invalide (format #RGB ou #RRGGBB)");
        err.statusCode = 400;
        throw err;
    }
    return s.length === 4 ? expandShortHexColor(s) : s;
}

export function seancePublic(doc) {
    const exceptionType = doc.exceptionType || "normal";
    const exceptionLabel = (doc.exceptionLabel ?? "").trim();
    const color =
        doc.color == null || doc.color === ""
            ? null
            : String(doc.color);

    return {
        id: doc._id.toString(),
        formationId: doc.formationId?.toString?.() ?? String(doc.formationId),
        salleId: doc.salleId?.toString?.() ?? String(doc.salleId),
        startDate: doc.startDate?.toISOString?.() ?? doc.startDate,
        endDate: doc.endDate?.toISOString?.() ?? doc.endDate,
        capacity: doc.capacity ?? null,
        notes: doc.notes ?? "",
        exceptionType,
        exceptionLabel,
        color,
        trainerAbsent: Boolean(doc.trainerAbsent),
        isArchived: doc.isArchived,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
    };
}
