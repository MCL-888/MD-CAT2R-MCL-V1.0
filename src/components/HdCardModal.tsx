import React, {useState} from 'react';
import {downloadDataUrlPng, shareCardImage} from '../services/exportCardHd';
import {exportImageDataUrlAsPdf} from '../services/exportPdf';

interface HdCardModalProps {
  dataUrl: string;
  filename: string;
  partCode: string;
  title?: string;
  subtitle?: string;
  shareLabel?: string;
  downloadLabel?: string;
  shareTitle?: string;
  onClose: () => void;
  notify: (msg: string) => void;
}

export const HdCardModal: React.FC<HdCardModalProps> = ({
  dataUrl,
  filename,
  partCode,
  title,
  subtitle,
  shareLabel = 'Compartir',
  downloadLabel = 'Descargar PNG HD',
  shareTitle,
  onClose,
  notify,
}) => {
  const [exportingPdf, setExportingPdf] = useState(false);

  const modalTitle = title || `Ficha Técnica HD · ${partCode}`;
  const modalSubtitle =
    subtitle || 'Imagen PNG HD (2000 px) y PDF · Incluye número de parte en el diagrama';
  const effectiveShareTitle = shareTitle || `Ficha Refacción ${partCode}`;

  const handleDownloadPdf = async () => {
    if (exportingPdf) return;
    setExportingPdf(true);
    try {
      await exportImageDataUrlAsPdf(
        dataUrl,
        filename,
        modalTitle,
        notify,
      );
    } catch (err: any) {
      notify(`No se pudo generar el PDF: ${err?.message || 'error'}`);
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Vista previa de ${modalTitle}`}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal-card">
        <div className="sec-head">
          <div>
            <h2 className="sec-title">{modalTitle}</h2>
            <div style={{fontSize: '12px', color: 'var(--muted)'}}>
              {modalSubtitle}
            </div>
          </div>
          <button type="button" className="btn btn-sec btn-sm" onClick={onClose} aria-label="Cerrar vista previa">
            Cerrar
          </button>
        </div>

        <div
          style={{
            background: 'var(--surface-subtle)',
            border: '1px solid var(--border)',
            borderRadius: '14px',
            padding: '10px',
            marginBottom: '12px',
            maxHeight: '69vh',
            overflow: 'auto',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-start',
          }}
        >
          <img
            src={dataUrl}
            alt={modalTitle}
            style={{
              maxWidth: '100%',
              maxHeight: '65vh',
              width: 'auto',
              height: 'auto',
              borderRadius: '10px',
              display: 'block',
              objectFit: 'contain',
            }}
          />
        </div>

        <div className="hd-modal-actions">
          <button
            type="button"
            className="btn btn-green"
            onClick={() => void shareCardImage(dataUrl, filename, effectiveShareTitle, notify)}
          >
            {shareLabel}
          </button>
          <button
            type="button"
            className="btn btn-pri"
            onClick={() => {
              void downloadDataUrlPng(dataUrl, filename);
              notify(`${filename} descargado`);
            }}
          >
            {downloadLabel}
          </button>
          <button
            type="button"
            className="btn btn-sec"
            disabled={exportingPdf}
            onClick={() => void handleDownloadPdf()}
          >
            {exportingPdf ? 'Generando PDF…' : 'Descargar PDF'}
          </button>
        </div>
      </div>
    </div>
  );
};
