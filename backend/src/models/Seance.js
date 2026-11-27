import mongoose from "mongoose";

export const SEANCE_EXCEPTION_TYPES = [
    "normal",
    "exception",
    "indisponible",
];

const seanceSchema = new mongoose.Schema(
    {
        formationId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Formation",
            required: true,
        },
        salleId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Salle",
            required: true,
        },
        startDate: { type: Date, required: true },
        endDate: { type: Date, required: true },
        capacity: {
            type: Number,
            default: null,
            validate: {
                validator(v) {
                    return v == null || (Number.isInteger(v) && v >= 1);
                },
                message: "Capacité doit être un entier ≥ 1 ou vide",
            },
        },
        notes: { type: String, default: "" },
        /**
         * Exception ponctuelle (ne touche pas la formation / récurrence) :
         * normal | exception | indisponible
         */
        exceptionType: {
            type: String,
            enum: SEANCE_EXCEPTION_TYPES,
            default: "normal",
        },
        /** Libellé affiché (ex. Réunion, Travaux) ; vide = titre formation. */
        exceptionLabel: { type: String, default: "" },
        /** Couleur calendrier pour cette occurrence ; null = couleur formation. */
        color: {
            type: String,
            default: null,
            validate: {
                validator(v) {
                    if (v == null || v === "") return true;
                    return /^#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(String(v));
                },
                message: "Couleur invalide (format #RGB ou #RRGGBB)",
            },
        },
        /** Formateur absent : séance grisée, salle libérée pour chevauchement. */
        trainerAbsent: { type: Boolean, default: false },
        isArchived: { type: Boolean, default: false },
    },
    { timestamps: true },
);

seanceSchema.index({ salleId: 1, startDate: 1, endDate: 1 });
seanceSchema.index({ formationId: 1 });
seanceSchema.index({ isArchived: 1, startDate: 1 });

export const Seance = mongoose.model("Seance", seanceSchema);
