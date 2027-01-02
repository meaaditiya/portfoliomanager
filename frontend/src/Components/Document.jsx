import React, { useState, useEffect, useRef } from 'react';
import { Folder, LinkIcon, Star, CheckSquare, File, ExternalLink, Upload, FolderPlus, Trash2, Edit2, Download, Home, ChevronRight, Search, X, Move, FileSpreadsheet, ArrowLeft, Check, Lock, Unlock, Shield, Link2, Copy, Eye } from 'lucide-react';
import './FileManager.css';

const API_URL = 'https://portfoliomanager-x896.onrender.com';

const ROOT = { id: null, name: 'Root', type: 'folder' };

const CHECKMARK_TYPES = [
  { id: 'checkbox', label: 'Checkbox' },
  { id: 'check', label: 'Check' },
  { id: 'circle', label: 'Circle' },
  { id: 'star', label: 'Star' },
  { id: 'heart', label: 'Heart' }
];

const VIEW_OPTIONS = [
  ['everyone', 'Everyone'],
  ['users', 'Logged-in users'],
  ['premium', 'Premium users only'],
  ['admin', 'Admin only (hidden)']
];

const DOWNLOAD_OPTIONS = [
  ['everyone', 'Everyone'],
  ['users', 'Logged-in users'],
  ['premium', 'Premium users only'],
  ['nobody', 'Nobody (view only)']
];

const ACCESS_LEVELS = [
  ['public', 'Public', 'No extra restriction', Unlock],
  ['private', 'Private', 'Needs a granted account or an access link', Shield],
  ['locked', 'Locked', 'Only the name is visible', Lock]
];

const EXCEL_TYPES = [
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv'
];

const isPdf = (item) => item.type === 'file' && Boolean(item.mimeType?.includes('pdf'));

const canSetDownload = (item) => item.type === 'folder' || isPdf(item);

const request = async (path, { method = 'GET', body, form } = {}) => {
  const token = localStorage.getItem('token');
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: form || (body ? JSON.stringify(body) : undefined)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || 'Request failed');
  return data;
};

const toUrl = (value) => {
  const text = String(value).trim();
  const isWeb = /^https?:\/\//i.test(text);
  const isDomain = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]?\.[a-z]{2,}(\/.*)?$/i.test(text);
  if (!isWeb && !isDomain) return null;
  try {
    return new URL(isWeb ? text : `https://${text}`);
  } catch {
    return null;
  }
};

const renderCellValue = (value) => {
  if (value === null || value === undefined || value === '') return '-';
  const url = toUrl(value);
  if (!url) return String(value);

  const path = url.pathname === '/' ? '' : url.pathname;
  const label = url.hostname + path.slice(0, 15) + (path.length > 15 ? '...' : '');

  return (
    <a href={url.href} target="_blank" rel="noopener noreferrer" className="fm-table__link" onClick={(e) => e.stopPropagation()} title={url.href}>
      <ExternalLink size={14} className="fm-table__link-icon" />
      <span className="fm-table__link-text">{label}</span>
    </a>
  );
};

const ItemIcon = ({ type }) => {
  const Icon = { folder: Folder, link: LinkIcon, excel: FileSpreadsheet }[type] || File;
  return <Icon size={40} className={`fm-file-item__icon fm-file-item__icon--${type}`} />;
};

const Modal = ({ title, size, onClose, children }) => (
  <div className="fm-modal" onClick={onClose}>
    <div className={`fm-modal__content ${size ? `fm-modal__content--${size}` : ''}`} onClick={(e) => e.stopPropagation()}>
      <h3>{title}</h3>
      {children}
    </div>
  </div>
);

export default function FileManager() {
  const [currentFolder, setCurrentFolder] = useState(null);
  const [items, setItems] = useState([]);
  const [breadcrumb, setBreadcrumb] = useState([ROOT]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [draggedItem, setDraggedItem] = useState(null);
  const [message, setMessage] = useState('');
  const [modal, setModal] = useState(null);
  const [name, setName] = useState('');
  const [linkForm, setLinkForm] = useState({ name: '', url: '' });
  const [folderTree, setFolderTree] = useState([]);
  const [fields, setFields] = useState([]);
  const [fieldsStatus, setFieldsStatus] = useState('loading');
  const [permissions, setPermissions] = useState({ viewBy: 'everyone', downloadBy: 'everyone', accessLevel: 'public' });
  const [links, setLinks] = useState([]);
  const [linkExpiry, setLinkExpiry] = useState(24);
  const [maxAccessCount, setMaxAccessCount] = useState('');
  const [requests, setRequests] = useState([]);
  const [requestStatus, setRequestStatus] = useState('pending');
  const [previewDraft, setPreviewDraft] = useState({ enabled: false, pageCount: 2 });
  const [excel, setExcel] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [editMode, setEditMode] = useState(false);
  const [selectedCell, setSelectedCell] = useState(null);
  const [editingCell, setEditingCell] = useState(null);
  const [cellValue, setCellValue] = useState('');
  const [editingHeader, setEditingHeader] = useState(null);
  const [headerValue, setHeaderValue] = useState('');
  const fieldsRequestRef = useRef(null);
  const cancelEditRef = useRef(false);
  const messageTimerRef = useRef(null);

  const showMessage = (text) => {
    setMessage(text);
    clearTimeout(messageTimerRef.current);
    messageTimerRef.current = setTimeout(() => setMessage(''), 3000);
  };

  const closeModal = () => setModal(null);

  const loadFolder = async (folderId = null) => {
    try {
      const data = await request(`/api/folder/contents${folderId ? `?parentId=${folderId}` : ''}`);
      setItems(data.items || []);
      setCurrentFolder(data.currentFolder);
      if (folderId) {
        const crumbs = await request(`/api/item/${folderId}/breadcrumb`);
        setBreadcrumb([ROOT, ...crumbs.breadcrumb]);
      } else {
        setBreadcrumb([ROOT]);
      }
      setSearchResults(null);
    } catch (err) {
      showMessage(err.message);
    }
  };

  useEffect(() => {
    loadFolder();
    return () => clearTimeout(messageTimerRef.current);
  }, []);

  const act = async (task, success) => {
    try {
      await task();
      showMessage(success);
      closeModal();
      await loadFolder(currentFolder?._id);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const parentId = () => currentFolder?._id || null;

  const createFolder = () => {
    if (!name.trim()) return;
    act(() => request('/api/admin/folder/create', { method: 'POST', body: { name, parentId: parentId() } }), 'Folder created');
  };

  const createLink = () => {
    if (!linkForm.name.trim() || !linkForm.url.trim()) {
      showMessage('Link name and URL are required');
      return;
    }
    act(() => request('/api/admin/link/create', { method: 'POST', body: { ...linkForm, parentId: parentId() } }), 'Link created');
  };

  const upload = (event, path, isExcel) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (isExcel && !EXCEL_TYPES.includes(file.type)) {
      showMessage('Please upload only Excel (.xlsx, .xls) or CSV files');
      return;
    }
    const form = new FormData();
    form.append('file', file);
    if (parentId()) form.append('parentId', parentId());
    showMessage('Uploading...');
    act(() => request(path, { method: 'POST', form }), 'Uploaded');
  };

  const deleteItem = (item) => {
    if (!window.confirm(`Delete ${item.name}?`)) return;
    const recursive = item.type === 'folder' && window.confirm('Delete all contents?');
    const path = recursive ? `/api/admin/folder/${item._id}/recursive` : `/api/admin/item/${item._id}`;
    act(() => request(path, { method: 'DELETE' }), 'Deleted');
  };

  const renameItem = () => {
    if (!name.trim()) return;
    act(() => request(`/api/admin/item/${modal.item._id}/rename`, { method: 'PATCH', body: { newName: name } }), 'Renamed');
  };

  const moveItem = (item, newParentId) =>
    act(() => request(`/api/admin/item/${item._id}/move`, { method: 'PATCH', body: { newParentId } }), 'Moved');

  const openMove = async (item) => {
    setModal({ type: 'move', item });
    setFolderTree([]);
    try {
      const data = await request('/api/folder/tree');
      setFolderTree(data.tree || []);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const openItem = (item) => {
    if (item.type === 'folder') loadFolder(item._id);
    else if (item.type === 'link') window.open(item.url, '_blank', 'noopener,noreferrer');
    else if (item.type === 'excel') openExcel(item);
    else downloadFile(item);
  };

  const downloadFile = async (item) => {
    try {
      const data = await request(`/api/download/${item._id}`);
      window.open(data.downloadUrl, '_blank');
    } catch (err) {
      showMessage(err.message);
    }
  };

  const search = async () => {
    if (!searchQuery.trim()) return;
    try {
      const data = await request(`/api/search?limit=50&q=${encodeURIComponent(searchQuery)}`);
      setSearchResults(data.results || []);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const loadLinks = async (itemId) => {
    try {
      const data = await request(`/api/admin/access/${itemId}/settings`);
      setLinks(data.privateAccessLinks || []);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const openPermissions = (item) => {
    setPermissions({
      viewBy: item.viewBy || 'everyone',
      downloadBy: item.downloadBy || 'everyone',
      accessLevel: item.accessLevel || 'public'
    });
    setLinks([]);
    setModal({ type: 'access', item });
    loadLinks(item._id);
  };

  const savePermissions = () => {
    const { item } = modal;
    act(async () => {
      await request(`/api/admin/item/${item._id}/permissions`, {
        method: 'PATCH',
        body: { viewBy: permissions.viewBy, downloadBy: permissions.downloadBy }
      });
      await request(`/api/admin/access/${item._id}/level`, {
        method: 'PATCH',
        body: { accessLevel: permissions.accessLevel }
      });
    }, 'Permissions saved');
  };

  const generateLink = async () => {
    const { item } = modal;
    try {
      await request(`/api/admin/access/${item._id}/level`, { method: 'PATCH', body: { accessLevel: 'private' } });
      await request(`/api/admin/access/${item._id}/generate-link`, {
        method: 'POST',
        body: {
          expiryHours: parseInt(linkExpiry, 10) || null,
          maxAccessCount: parseInt(maxAccessCount, 10) || null
        }
      });
      showMessage('Private link generated');
      await loadLinks(item._id);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const revokeLink = async (linkId) => {
    if (!window.confirm('Revoke this access link?')) return;
    try {
      await request(`/api/admin/access/${modal.item._id}/link/${linkId}`, { method: 'DELETE' });
      showMessage('Link revoked');
      await loadLinks(modal.item._id);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const copyLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      showMessage('Link copied');
    } catch {
      showMessage('Failed to copy link');
    }
  };

  const loadRequests = async (status) => {
    setRequestStatus(status);
    try {
      const data = await request(`/api/admin/access-requests?status=${status}`);
      setRequests(data.requests || []);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const answerRequest = async (requestId, action) => {
    const adminResponse = window.prompt(action === 'approve' ? 'Admin message (optional):' : 'Rejection reason (optional):');
    if (adminResponse === null) return;
    try {
      await request(`/api/admin/access-requests/${requestId}/${action}`, {
        method: 'POST',
        body: { adminResponse, ...(action === 'approve' ? { expiryHours: 720 } : {}) }
      });
      showMessage(action === 'approve' ? 'Request approved and email sent' : 'Request rejected');
      await loadRequests(requestStatus);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const openFields = async (item) => {
    fieldsRequestRef.current = item._id;
    setFields([]);
    setFieldsStatus('loading');
    setModal({ type: 'fields', item });
    try {
      const data = await request(`/api/admin/excel/${item._id}/checkmark-fields`);
      if (fieldsRequestRef.current !== item._id) return;
      setFields(data.checkmarkFields || []);
      setFieldsStatus('ready');
    } catch (err) {
      if (fieldsRequestRef.current !== item._id) return;
      setFieldsStatus('error');
      showMessage(err.message);
    }
  };

  const updateField = (index, key, value) =>
    setFields((prev) => prev.map((field, i) => (i === index ? { ...field, [key]: value } : field)));

  const saveFields = () => {
    if (fieldsStatus !== 'ready') return;
    if (fields.some((f) => !f.fieldName.trim())) {
      showMessage('Every field needs a name');
      return;
    }
    act(() => request(`/api/admin/excel/${modal.item._id}/checkmark-fields`, { method: 'POST', body: { fields } }), 'Checkmark fields updated');
  };

  const savePreview = () =>
    act(() => request(`/api/admin/item/${modal.item._id}/preview-toggle`, { method: 'PATCH', body: previewDraft }), 'Preview settings updated');

  const setBookmarking = (enabled) =>
    act(() => request(`/api/admin/item/${modal.item._id}/bookmark-toggle`, { method: 'PATCH', body: { enabled } }), `Bookmarking ${enabled ? 'enabled' : 'disabled'}`);

  const openExcel = async (item) => {
    try {
      const data = await request(`/api/excel/${item._id}/data`);
      setExcel({ item, data });
      setSheet(data.sheetNames?.[0] || null);
      setEditMode(false);
      setSelectedCell(null);
      setEditingCell(null);
      setEditingHeader(null);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const editSheet = async (action, details, success) => {
    const sheetName = sheet;
    try {
      const result = await request(`/api/admin/excel/${excel.item._id}/edit`, {
        method: 'PATCH',
        body: { action, data: { sheetName, ...details } }
      });
      setExcel((prev) => prev && { ...prev, data: { ...prev.data, data: { ...prev.data.data, [sheetName]: result.data } } });
      showMessage(success);
    } catch (err) {
      showMessage(err.message);
    }
  };

  const startCellEdit = (row, col, value) => {
    setEditingCell({ row, col });
    setCellValue(value ?? '');
  };

  const finishCellEdit = (rowIndex, columnName, original) => {
    const cancelled = cancelEditRef.current;
    cancelEditRef.current = false;
    setEditingCell(null);
    if (!cancelled && String(cellValue) !== String(original ?? '')) {
      editSheet('UPDATE_CELL', { rowIndex, columnName, newValue: cellValue }, 'Cell updated');
    }
  };

  const finishHeaderEdit = (oldName) => {
    setEditingHeader(null);
    const newColumnName = headerValue.trim();
    if (newColumnName && newColumnName !== oldName) {
      editSheet('UPDATE_HEADER', { columnName: oldName, newColumnName }, 'Column renamed');
    }
  };

  const onCellKeyDown = (e, row, col, headers, rows) => {
    if (!editMode || editingCell) return;
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      const nextRow = Math.min(Math.max(row + moves[e.key][0], 0), rows.length - 1);
      const nextCol = Math.min(Math.max(col + moves[e.key][1], 0), headers.length - 1);
      setSelectedCell({ row: nextRow, col: nextCol });
      const table = e.currentTarget.closest('tbody');
      table.querySelector(`[data-cell="${nextRow}-${nextCol}"]`)?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      startCellEdit(row, col, rows[row][headers[col]]);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      editSheet('UPDATE_CELL', { rowIndex: row, columnName: headers[col], newValue: '' }, 'Cell cleared');
    }
  };

  if (excel) {
    const rows = excel.data.data[sheet] || [];
    const headers = rows.length ? Object.keys(rows[0]) : [];

    return (
      <div className="fm-container">
        {message && <div className="fm-message">{message}</div>}
        <div className="fm-excel-view">
          <div className="fm-excel-header">
            <button onClick={() => setExcel(null)} className="fm-back-btn">
              <ArrowLeft size={20} />
              <span>Back to Files</span>
            </button>
            <h2 className="fm-excel-title">
              <FileSpreadsheet size={24} className="fm-excel-title__icon" />
              {excel.item.name}
            </h2>
            <button
              onClick={() => {
                setEditMode(!editMode);
                setSelectedCell(null);
                setEditingCell(null);
                setEditingHeader(null);
              }}
              className={`fm-tool-btn ${editMode ? 'fm-excel-header__done' : 'fm-excel-header__edit'}`}
            >
              {editMode ? <Check size={16} /> : <Edit2 size={16} />}
              <span>{editMode ? 'Done Editing' : 'Edit File'}</span>
            </button>
          </div>

          {excel.data.sheetNames?.length > 1 && (
            <div className="fm-sheet-tabs">
              {excel.data.sheetNames.map((sheetName) => (
                <button
                  key={sheetName}
                  onClick={() => {
                    setSheet(sheetName);
                    setSelectedCell(null);
                    setEditingCell(null);
                    setEditingHeader(null);
                  }}
                  className={`fm-sheet-tab ${sheet === sheetName ? 'fm-sheet-tab--active' : ''}`}
                >
                  {sheetName}
                </button>
              ))}
            </div>
          )}

          <div className="fm-excel-info">
            <span>Total Rows: {rows.length}</span>
            <span>Columns: {headers.length}</span>
            {editMode && <span className="fm-excel-info__edit-mode">● EDIT MODE</span>}
          </div>

          {editMode && (
            <div className="fm-edit-toolbar">
              <button onClick={() => editSheet('ADD_ROW', {}, 'Row added')} className="fm-edit-btn">+ Add Row</button>
              <button
                onClick={() => {
                  const column = window.prompt('Enter column name:');
                  if (column?.trim()) editSheet('ADD_COLUMN', { newColumnName: column.trim() }, 'Column added');
                }}
                className="fm-edit-btn"
              >
                + Add Column
              </button>
              <div className="fm-edit-hint">
                <span>Double-click or press Enter to edit, arrow keys to move, Delete to clear</span>
              </div>
            </div>
          )}

          {rows.length === 0 ? (
            <div className="fm-empty-state">No data in this sheet</div>
          ) : (
            <div className="fm-table-wrapper">
              <table className="fm-table">
                <thead>
                  <tr>
                    <th className="fm-table__header">#</th>
                    {editMode && <th className="fm-table__header fm-table__header--actions">Actions</th>}
                    {headers.map((header, col) => (
                      <th key={header} className="fm-table__header">
                        {!editMode ? header : editingHeader === col ? (
                          <input
                            value={headerValue}
                            onChange={(e) => setHeaderValue(e.target.value)}
                            onBlur={() => finishHeaderEdit(header)}
                            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                            className="fm-header-input"
                            autoFocus
                          />
                        ) : (
                          <div className="fm-header-edit-container">
                            <span
                              className="fm-editable-header"
                              onClick={() => {
                                setEditingHeader(col);
                                setHeaderValue(header);
                              }}
                            >
                              {header}
                            </span>
                            <button
                              onClick={() => window.confirm(`Delete column "${header}"?`) && editSheet('DELETE_COLUMN', { columnName: header }, 'Column deleted')}
                              className="fm-mini-delete-btn"
                              title="Delete Column"
                            >
                              <X size={12} />
                            </button>
                          </div>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className={`fm-table__row ${selectedCell?.row === rowIndex ? 'fm-table__row--selected' : ''}`}>
                      <td className="fm-table__cell">{rowIndex + 1}</td>
                      {editMode && (
                        <td className="fm-table__cell">
                          <button
                            onClick={() => window.confirm('Delete this row?') && editSheet('DELETE_ROW', { rowIndex }, 'Row deleted')}
                            className="fm-row-delete-btn"
                            title="Delete Row"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      )}
                      {headers.map((header, col) => {
                        const selected = selectedCell?.row === rowIndex && selectedCell?.col === col;
                        const editing = editingCell?.row === rowIndex && editingCell?.col === col;
                        return (
                          <td
                            key={header}
                            data-cell={`${rowIndex}-${col}`}
                            className={`fm-table__cell ${selected ? 'fm-table__cell--selected' : ''} ${editMode ? 'fm-table__cell--editable' : ''}`}
                            onClick={() => editMode && setSelectedCell({ row: rowIndex, col })}
                            onDoubleClick={() => editMode && startCellEdit(rowIndex, col, row[header])}
                            onKeyDown={(e) => onCellKeyDown(e, rowIndex, col, headers, rows)}
                            tabIndex={editMode ? 0 : -1}
                          >
                            {editing ? (
                              <input
                                value={cellValue}
                                onChange={(e) => setCellValue(e.target.value)}
                                onBlur={() => finishCellEdit(rowIndex, header, row[header])}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Escape') cancelEditRef.current = true;
                                  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                                }}
                                className="fm-cell-input"
                                autoFocus
                              />
                            ) : (
                              renderCellValue(row[header])
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  const renderTree = (folders, level = 0) =>
    folders
      .filter((folder) => folder._id !== modal.item._id)
      .map((folder) => (
        <div key={folder._id} style={{ paddingLeft: level * 16 }}>
          <div className="fm-tree-item" onClick={() => moveItem(modal.item, folder._id)}>
            <Folder size={16} />
            <span className="fm-tree-item__name">{folder.name}</span>
          </div>
          {folder.children && renderTree(folder.children, 1)}
        </div>
      ));

  const visibleItems = searchResults || items;

  const actionButton = (title, Icon, onClick, extra = '') => (
    <button
      className={`fm-icon-btn ${extra}`}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <Icon size={16} />
    </button>
  );

  return (
    <div className="fm-container">
      <div className="fm-header">
        <div className="fm-header__left">
          <Folder size={24} className="fm-header__icon" />
          <h2 className="fm-header__title">File Manager</h2>
        </div>
        <div className="fm-search-bar">
          <input
            type="text"
            placeholder="Search files and folders..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
            className="fm-search-input"
          />
          <button onClick={search} className="fm-search-btn"><Search size={16} /></button>
          {searchResults && (
            <button
              onClick={() => {
                setSearchResults(null);
                setSearchQuery('');
              }}
              className="fm-clear-btn"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {message && <div className="fm-message">{message}</div>}

      {!searchResults && (
        <div className="fm-breadcrumb">
          {breadcrumb.map((crumb, index) => (
            <React.Fragment key={crumb.id || 'root'}>
              <span
                className={`fm-breadcrumb__item ${index === breadcrumb.length - 1 ? 'fm-breadcrumb__item--active' : ''}`}
                onClick={() => loadFolder(crumb.id)}
              >
                {index === 0 ? <Home size={16} /> : crumb.name}
              </span>
              {index < breadcrumb.length - 1 && <ChevronRight size={16} className="fm-breadcrumb__chevron" />}
            </React.Fragment>
          ))}
        </div>
      )}

      <div className="fm-toolbar">
        <input type="file" id="fileInput" className="fm-file-input" onChange={(e) => upload(e, '/api/admin/document/upload', false)} />
        <input type="file" id="excelInput" accept=".xlsx,.xls,.csv" className="fm-file-input" onChange={(e) => upload(e, '/api/admin/excel/upload', true)} />
        <button onClick={() => document.getElementById('fileInput').click()} className="fm-tool-btn">
          <Upload size={16} />
          <span>Upload File</span>
        </button>
        <button
          onClick={() => {
            setName('');
            setModal({ type: 'folder' });
          }}
          className="fm-tool-btn"
        >
          <FolderPlus size={16} />
          <span>New Folder</span>
        </button>
        <button
          onClick={() => {
            setLinkForm({ name: '', url: '' });
            setModal({ type: 'link' });
          }}
          className="fm-tool-btn"
        >
          <LinkIcon size={16} />
          <span>Add Link</span>
        </button>
        <button onClick={() => document.getElementById('excelInput').click()} className="fm-tool-btn">
          <FileSpreadsheet size={16} />
          <span>Upload Excel</span>
        </button>
        <button
          onClick={() => {
            setRequests([]);
            setModal({ type: 'requests' });
            loadRequests('pending');
          }}
          className="fm-tool-btn fm-tool-btn--access"
        >
          <Shield size={16} />
          <span>Access Requests</span>
        </button>
      </div>

      <div className="fm-file-grid">
        {visibleItems.length === 0 && (
          <div className="fm-empty-state">
            <Folder size={64} className="fm-empty-state__icon" />
            <p>{searchResults ? 'No results found' : 'This folder is empty'}</p>
          </div>
        )}
        {visibleItems.map((item) => {
          const viewBy = item.viewBy || 'everyone';
          const downloadBy = item.downloadBy || 'everyone';
          return (
            <div
              key={item._id}
              className={`fm-file-item ${draggedItem?._id === item._id ? 'fm-file-item--dragging' : ''}`}
              draggable
              onDragStart={() => setDraggedItem(item)}
              onDragEnd={() => setDraggedItem(null)}
              onDragOver={item.type === 'folder' ? (e) => e.preventDefault() : undefined}
              onDrop={(e) => {
                e.preventDefault();
                if (item.type === 'folder' && draggedItem && draggedItem._id !== item._id) moveItem(draggedItem, item._id);
              }}
              onDoubleClick={() => openItem(item)}
            >
              <ItemIcon type={item.type} />
              <div className="fm-file-item__name">{item.name}</div>
              {item.type === 'file' && <div className="fm-file-item__size">{((item.size || 0) / 1024).toFixed(2)} KB</div>}
              {item.type === 'link' && <div className="fm-file-item__link-url">{item.url}</div>}
              {item.type === 'excel' && <div className="fm-file-item__size">{item.rowCount} rows</div>}
              <div className="fm-file-item__size">
                View: {viewBy}
                {canSetDownload(item) && ` | Download: ${downloadBy}`}
              </div>
              <div className="fm-file-item__actions">
                {item.type === 'file' && actionButton('Download', Download, () => downloadFile(item))}
                {(item.type === 'link' || item.type === 'excel') && actionButton('Open', ExternalLink, () => openItem(item))}
                {actionButton('Rename', Edit2, () => {
                  setName(item.name);
                  setModal({ type: 'rename', item });
                })}
                {actionButton('Move', Move, () => openMove(item))}
                {actionButton('Delete', Trash2, () => deleteItem(item), 'fm-icon-btn--delete')}
                {actionButton('Bookmark settings', Star, () => setModal({ type: 'bookmark', item }), item.bookmarkEnabled ? 'fm-icon-btn--active' : '')}
                {item.type === 'excel' && actionButton('Checkmark fields', CheckSquare, () => openFields(item))}
                {actionButton(
                  'Who can view and download',
                  item.accessLevel === 'locked' ? Lock : item.accessLevel === 'private' ? Shield : Unlock,
                  () => openPermissions(item),
                  'fm-icon-btn--access'
                )}
                {isPdf(item) && actionButton('Preview settings', Eye, () => {
                  setPreviewDraft({ enabled: item.previewEnabled || false, pageCount: item.previewPageCount || 2 });
                  setModal({ type: 'preview', item });
                }, item.previewEnabled ? 'fm-icon-btn--active' : '')}
              </div>
            </div>
          );
        })}
      </div>

      {(modal?.type === 'folder' || modal?.type === 'rename') && (
        <Modal title={modal.type === 'folder' ? 'Create New Folder' : `Rename ${modal.item.type}`} onClose={closeModal}>
          <input
            value={name}
            placeholder="Name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (modal.type === 'folder' ? createFolder() : renameItem())}
            className="fm-input"
            autoFocus
          />
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
            <button onClick={modal.type === 'folder' ? createFolder : renameItem} className="fm-submit-btn">
              {modal.type === 'folder' ? 'Create' : 'Rename'}
            </button>
          </div>
        </Modal>
      )}

      {modal?.type === 'link' && (
        <Modal title="Add New Link" onClose={closeModal}>
          <input placeholder="Link name" value={linkForm.name} onChange={(e) => setLinkForm({ ...linkForm, name: e.target.value })} className="fm-input" autoFocus />
          <input
            type="url"
            placeholder="https://example.com"
            value={linkForm.url}
            onChange={(e) => setLinkForm({ ...linkForm, url: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && createLink()}
            className="fm-input"
          />
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
            <button onClick={createLink} className="fm-submit-btn">Add Link</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'move' && (
        <Modal title={`Move ${modal.item.name}`} onClose={closeModal}>
          <div className="fm-tree-container">
            <div className="fm-tree-item" onClick={() => moveItem(modal.item, null)}>
              <Home size={16} />
              <span className="fm-tree-item__name">Root</span>
            </div>
            {renderTree(folderTree)}
          </div>
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'bookmark' && (
        <Modal title="Bookmark Settings" onClose={closeModal}>
          <p className="fm-modal__item-name"><strong>{modal.item.name}</strong></p>
          <p className="fm-modal__description">Current status: {modal.item.bookmarkEnabled ? 'Enabled' : 'Disabled'}</p>
          <div className="fm-modal__actions">
            <button onClick={() => setBookmarking(false)} className="fm-cancel-btn">Disable Bookmarking</button>
            <button onClick={() => setBookmarking(true)} className="fm-submit-btn">Enable Bookmarking</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'fields' && (
        <Modal title="Manage Checkmark Fields" size="wide" onClose={closeModal}>
          <p className="fm-modal__description"><strong>{modal.item.name}</strong></p>
          {fieldsStatus !== 'ready' ? (
            <div className="fm-empty-fields">
              {fieldsStatus === 'loading' ? 'Loading fields...' : 'Could not load fields. Close and try again.'}
            </div>
          ) : fields.length === 0 ? (
            <div className="fm-empty-fields">No checkmark fields yet. Add one below.</div>
          ) : (
            fields.map((field, index) => (
              <div key={field.fieldId} className="fm-checkmark-field">
                <input placeholder="Field name" value={field.fieldName} onChange={(e) => updateField(index, 'fieldName', e.target.value)} className="fm-input fm-checkmark-field__input" />
                <select value={field.checkmarkType || 'checkbox'} onChange={(e) => updateField(index, 'checkmarkType', e.target.value)} className="fm-input fm-checkmark-field__select">
                  {CHECKMARK_TYPES.map((type) => (
                    <option key={type.id} value={type.id}>{type.label}</option>
                  ))}
                </select>
                <button onClick={() => setFields((prev) => prev.filter((_, i) => i !== index))} className="fm-icon-btn fm-icon-btn--delete" title="Remove Field">
                  <Trash2 size={16} />
                </button>
              </div>
            ))
          )}
          <button
            onClick={() => setFields((prev) => [...prev, { fieldName: '', fieldId: `field_${Date.now()}`, checkmarkType: 'checkbox' }])}
            className="fm-tool-btn fm-add-field-btn"
            disabled={fieldsStatus !== 'ready'}
          >
            + Add Checkmark Field
          </button>
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
            <button onClick={saveFields} className="fm-submit-btn" disabled={fieldsStatus !== 'ready'}>Save Fields</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'access' && (
        <Modal title={`Permissions: ${modal.item.name}`} size="wide" onClose={closeModal}>
          <div className="fm-access-section">
            <label className="fm-access-label">Who can view:</label>
            <select className="fm-input" value={permissions.viewBy} onChange={(e) => setPermissions({ ...permissions, viewBy: e.target.value })}>
              {VIEW_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
            <label className="fm-access-label">Who can download:</label>
            <select
              className="fm-input"
              value={permissions.downloadBy}
              disabled={!canSetDownload(modal.item)}
              onChange={(e) => setPermissions({ ...permissions, downloadBy: e.target.value })}
            >
              {DOWNLOAD_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
            <p className="fm-form-hint">
              {modal.item.type === 'folder'
                ? 'Applies to everything inside. The stricter rule always wins. Download rules affect PDFs only.'
                : canSetDownload(modal.item)
                  ? 'A stricter rule on a parent folder still applies.'
                  : 'Download rules apply to PDFs only.'}
            </p>
          </div>

          <div className="fm-access-section">
            <label className="fm-access-label">Extra restriction:</label>
            <div className="fm-access-options">
              {ACCESS_LEVELS.map(([value, label, description, Icon]) => (
                <label key={value} className="fm-radio-label">
                  <input
                    type="radio"
                    name="accessLevel"
                    checked={permissions.accessLevel === value}
                    onChange={() => setPermissions({ ...permissions, accessLevel: value })}
                  />
                  <Icon size={16} className="fm-radio-label__icon" />
                  <div className="fm-radio-label__content">
                    <strong>{label}</strong>
                    <p className="fm-radio-label__description">{description}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {permissions.accessLevel === 'private' && (
            <div className="fm-access-links-section">
              <h4 className="fm-access-links-title">Private Access Links</h4>
              {links.length === 0 && <p className="fm-access-links-empty">No access links generated yet</p>}
              <div className="fm-access-links-list">
                {links.map((link) => (
                  <div key={link.linkId} className="fm-access-link">
                    <div className="fm-access-link__content">
                      <div className="fm-access-link__url">{link.accessUrl.slice(0, 50)}...</div>
                      <div className="fm-access-link__meta">
                        Uses: {link.accessCount} | Expires: {link.expiresAt ? new Date(link.expiresAt).toLocaleString() : 'Never'} | {link.isActive ? 'Active' : 'Revoked'}
                      </div>
                    </div>
                    <button onClick={() => copyLink(link.accessUrl)} className="fm-copy-btn" title="Copy link"><Copy size={14} /></button>
                    <button onClick={() => revokeLink(link.linkId)} className="fm-icon-btn fm-icon-btn--delete" disabled={!link.isActive} title="Revoke">
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
              <label className="fm-form-label">Link expiry in hours (blank for none):</label>
              <input type="number" min="1" value={linkExpiry} onChange={(e) => setLinkExpiry(e.target.value)} className="fm-input" />
              <label className="fm-form-label">Max access count (blank for unlimited):</label>
              <input type="number" min="1" value={maxAccessCount} onChange={(e) => setMaxAccessCount(e.target.value)} className="fm-input" />
              <button onClick={generateLink} className="fm-tool-btn fm-generate-link-btn">
                <Link2 size={16} />
                <span>Generate New Link</span>
              </button>
            </div>
          )}

          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
            <button onClick={savePermissions} className="fm-submit-btn">Save Permissions</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'requests' && (
        <Modal title="Access Requests" size="extra-wide" onClose={closeModal}>
          <div className="fm-request-filters">
            {['pending', 'approved', 'rejected'].map((status) => (
              <button key={status} onClick={() => loadRequests(status)} className="fm-tool-btn">
                {status[0].toUpperCase() + status.slice(1)}
              </button>
            ))}
          </div>
          {requests.length === 0 ? (
            <div className="fm-no-requests">No access requests found</div>
          ) : (
            <div className="fm-requests-list">
              {requests.map((item) => (
                <div key={item._id} className={`fm-request ${item.status === 'pending' ? 'fm-request--pending' : ''}`}>
                  <div className="fm-request__header">
                    <div>
                      <strong>{item.userName}</strong>
                      <span className="fm-request__email">{item.userEmail}</span>
                    </div>
                    <div className={`fm-request__status fm-request__status--${item.status}`}>{item.status.toUpperCase()}</div>
                  </div>
                  <div className="fm-request__field"><strong>Document:</strong> {item.documentId?.name || 'N/A'}</div>
                  <div className="fm-request__message">
                    <strong>Message:</strong>
                    <p>{item.requestMessage}</p>
                  </div>
                  <div className="fm-request__date">Requested: {new Date(item.requestedAt).toLocaleString()}</div>
                  {item.status === 'pending' && (
                    <div className="fm-request__actions">
                      <button onClick={() => answerRequest(item._id, 'approve')} className="fm-submit-btn">Approve (30 days)</button>
                      <button onClick={() => answerRequest(item._id, 'reject')} className="fm-cancel-btn fm-cancel-btn--reject">Reject</button>
                    </div>
                  )}
                  {item.accessLink && (
                    <div className="fm-request__link">
                      <div className="fm-request__link-label">Access Link Generated:</div>
                      <div className="fm-request__link-value">{item.accessLink}</div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Close</button>
          </div>
        </Modal>
      )}

      {modal?.type === 'preview' && (
        <Modal title="Preview Settings" onClose={closeModal}>
          <p className="fm-modal__item-name"><strong>{modal.item.name}</strong></p>
          <label className="fm-form-label">
            <input type="checkbox" checked={previewDraft.enabled} onChange={(e) => setPreviewDraft({ ...previewDraft, enabled: e.target.checked })} />
            Enable Preview
          </label>
          <label className="fm-form-label">Pages to show in preview:</label>
          <select
            value={previewDraft.pageCount}
            onChange={(e) => setPreviewDraft({ ...previewDraft, pageCount: Number(e.target.value) })}
            className="fm-input"
            disabled={!previewDraft.enabled}
          >
            {[1, 2, 3].map((count) => (
              <option key={count} value={count}>{count}</option>
            ))}
          </select>
          <div className="fm-modal__actions">
            <button onClick={closeModal} className="fm-cancel-btn">Cancel</button>
            <button onClick={savePreview} className="fm-submit-btn">Save</button>
          </div>
        </Modal>
      )}
    </div>
  );
}