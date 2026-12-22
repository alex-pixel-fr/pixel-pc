// Formats Documents / Tableur / Présentations du compte Pixel et
// moteur de formules du tableur. Pur (aucun DOM, aucun réseau) :
// utilisé par app.js dans le navigateur et par tests/ en Node.
//
// Formats supposés (côté Android en cours d'implémentation, donc
// lecture tolérante) :
//   documents     {documents:[{id,title,body|html|text,updated}],
//                  deleted:{id:horodatage}}
//   tableur       {tableur:[{id,title,cells:{"A1":"valeur ou
//                  =formule"},updated}],deleted:{}}
//   presentations {presentations:[{id,title,slides:[{title,text}],
//                  updated}],deleted:{}}
// La liste peut aussi être sous "items" ou "files" (et quelques
// variantes) : on relit sous la même clé qu'à la lecture, on
// conserve les champs inconnus des items et de la racine, pour ne
// rien perdre de ce que l'appli Android écrira.
(function (global) {
  'use strict';

  var KINDS = {
    documents: { key: 'documents',
                 altKeys: ['documents', 'docs', 'items', 'files'] },
    tableur: { key: 'tableur',
               altKeys: ['tableur', 'tableurs', 'sheets', 'items',
                         'files'] },
    presentations: { key: 'presentations',
                     altKeys: ['presentations', 'presentation',
                               'items', 'files'] }
  };

  function isObj(x) {
    return !!x && typeof x === 'object' && !Array.isArray(x);
  }

  // deleted : {id: ts} attendu, tableau d'ids accepté aussi.
  function parseDeleted(raw) {
    var out = {};
    if (Array.isArray(raw)) {
      raw.forEach(function (id) { out[String(id)] = 1; });
    } else if (isObj(raw)) {
      Object.keys(raw).forEach(function (id) {
        out[String(id)] = raw[id];
      });
    }
    return out;
  }

  // data : chaîne JSON déchiffrée (ou null). Retourne
  // {kind, key, items, deleted, extra} ; lève si JSON illisible
  // (on n'écrase jamais des données qu'on n'a pas su lire).
  function parseSpace(kind, data) {
    var spec = KINDS[kind];
    if (!spec) throw new Error('Espace inconnu : ' + kind);
    var state = { kind: kind, key: spec.key, items: [],
                  deleted: {}, extra: {} };
    if (data == null || data === '') return state;
    var root = typeof data === 'string' ? JSON.parse(data) : data;
    if (Array.isArray(root)) root = { items: root };
    if (!isObj(root)) throw new Error('Format inattendu pour ' +
      kind + '.');
    var list = null;
    for (var i = 0; i < spec.altKeys.length; i++) {
      if (Array.isArray(root[spec.altKeys[i]])) {
        state.key = spec.altKeys[i];
        list = root[spec.altKeys[i]];
        break;
      }
    }
    state.deleted = parseDeleted(root.deleted);
    Object.keys(root).forEach(function (k) {
      if (k !== state.key && k !== 'deleted' &&
          spec.altKeys.indexOf(k) < 0) state.extra[k] = root[k];
    });
    (list || []).forEach(function (raw) {
      if (!isObj(raw)) return;
      var item = {};
      Object.keys(raw).forEach(function (k) { item[k] = raw[k]; });
      item.id = raw.id != null ? String(raw.id)
        : 'web-' + Math.random().toString(36).slice(2, 10);
      item.title = raw.title != null ? String(raw.title) : '';
      item.updated = typeof raw.updated === 'number'
        ? raw.updated : 0;
      if (kind === 'documents') {
        item.html = typeof raw.html === 'string' ? raw.html : null;
        item.body = typeof raw.body === 'string' ? raw.body
          : (typeof raw.text === 'string' ? raw.text : '');
      } else if (kind === 'tableur') {
        item.cells = {};
        if (isObj(raw.cells)) {
          Object.keys(raw.cells).forEach(function (ref) {
            var v = raw.cells[ref];
            if (v != null && String(v) !== '') {
              item.cells[normalizeRef(ref)] = String(v);
            }
          });
        }
      } else if (kind === 'presentations') {
        item.slides = [];
        (Array.isArray(raw.slides) ? raw.slides : [])
          .forEach(function (s) {
            if (!isObj(s)) return;
            var slide = {};
            Object.keys(s).forEach(function (k) {
              slide[k] = s[k];
            });
            slide.title = s.title != null ? String(s.title) : '';
            slide.text = s.text != null ? String(s.text)
              : (s.body != null ? String(s.body) : '');
            item.slides.push(slide);
          });
      }
      if (!state.deleted[item.id]) state.items.push(item);
    });
    return state;
  }

  // Sérialise en JSON prêt à chiffrer. Les tombstones (deleted)
  // sont conservés ; les items supprimés ne réapparaissent pas.
  function serializeSpace(state) {
    var root = {};
    Object.keys(state.extra || {}).forEach(function (k) {
      root[k] = state.extra[k];
    });
    root[state.key || KINDS[state.kind].key] = state.items
      .filter(function (it) { return !state.deleted[it.id]; })
      .map(function (it) {
        var out = {};
        Object.keys(it).forEach(function (k) { out[k] = it[k]; });
        if (state.kind === 'documents') {
          // html = texte riche du web ; body/text = texte brut,
          // pour une appli Android qui ne lirait que le brut.
          if (out.html == null) delete out.html;
          out.body = it.body || '';
          out.text = it.body || '';
        }
        if (state.kind === 'tableur') {
          var cells = {};
          Object.keys(it.cells || {}).forEach(function (ref) {
            if (String(it.cells[ref]) !== '') {
              cells[ref] = String(it.cells[ref]);
            }
          });
          out.cells = cells;
        }
        return out;
      });
    root.deleted = state.deleted || {};
    return JSON.stringify(root);
  }

  function newId() {
    return 'web-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  }

  // ---------- tableur : références et formules ----------
  function normalizeRef(ref) {
    return String(ref || '').trim().toUpperCase()
      .replace(/\$/g, '');
  }
  function colName(n) { // 1 -> A, 27 -> AA
    var s = '';
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }
  function colIndex(name) {
    var n = 0;
    for (var i = 0; i < name.length; i++) {
      n = n * 26 + (name.charCodeAt(i) - 64);
    }
    return n;
  }
  function parseRef(ref) {
    var m = /^([A-Z]+)([0-9]+)$/.exec(normalizeRef(ref));
    if (!m) return null;
    return { col: colIndex(m[1]), row: parseInt(m[2], 10) };
  }

  var FUNCTIONS = {
    SOMME: 'sum', SUM: 'sum',
    MOYENNE: 'avg', AVERAGE: 'avg',
    MIN: 'min', MAX: 'max',
    NB: 'count', COUNT: 'count',
    PRODUIT: 'product', PRODUCT: 'product'
  };

  function FormulaError(code) { this.code = code; }

  // Évalue une cellule : {value: nombre|texte|null, error: code|null}
  // null = cellule vide. Formules : =A1+B2, =SOMME(A1:B5),
  // =MOYENNE(A1;A2), + - * / ^ %, parenthèses, virgule décimale,
  // arguments séparés par ; (ou , hors nombre décimal).
  function evalCell(cells, ref, seen) {
    ref = normalizeRef(ref);
    var raw = cells ? cells[ref] : undefined;
    if (raw == null || String(raw).trim() === '') {
      return { value: null, error: null };
    }
    raw = String(raw).trim();
    if (raw.charAt(0) !== '=') {
      var num = parseNumber(raw);
      return { value: num !== null ? num : raw, error: null };
    }
    seen = seen || {};
    if (seen[ref]) return { value: null, error: '#CYCLE!' };
    seen[ref] = true;
    try {
      var tokens = tokenize(raw.substring(1));
      var pos = { i: 0 };
      var v = parseExpr(cells, tokens, pos, seen);
      if (pos.i < tokens.length) throw new FormulaError('#VALEUR!');
      if (typeof v !== 'number' || !isFinite(v)) {
        throw new FormulaError(
          v === Infinity || v === -Infinity ? '#DIV/0!' : '#VALEUR!');
      }
      delete seen[ref];
      return { value: v, error: null };
    } catch (e) {
      delete seen[ref];
      return { value: null,
               error: e instanceof FormulaError ? e.code : '#VALEUR!' };
    }
  }

  function parseNumber(s) {
    if (/^[+-]?[0-9]+([.,][0-9]+)?$/.test(s)) {
      return parseFloat(s.replace(',', '.'));
    }
    return null;
  }

  function tokenize(src) {
    var tokens = [], i = 0;
    while (i < src.length) {
      var c = src.charAt(i);
      if (c === ' ' || c === '\t') { i++; continue; }
      var rest = src.substring(i);
      var m;
      if ((m = /^[0-9]+([.,][0-9]+)?/.exec(rest))) {
        tokens.push({ t: 'num',
                      v: parseFloat(m[0].replace(',', '.')) });
        i += m[0].length;
      } else if ((m = /^\$?[A-Za-z]+\$?[0-9]+/.exec(rest)) &&
                 !/^[A-Za-z]+\(/.test(rest)) {
        tokens.push({ t: 'ref', v: normalizeRef(m[0]) });
        i += m[0].length;
      } else if ((m = /^[A-Za-zÀ-ÿ]+/.exec(rest))) {
        tokens.push({ t: 'name', v: m[0].toUpperCase() });
        i += m[0].length;
      } else if ('+-*/^%():;,'.indexOf(c) >= 0) {
        tokens.push({ t: c });
        i++;
      } else {
        throw new FormulaError('#VALEUR!');
      }
    }
    return tokens;
  }

  function peek(tokens, pos) { return tokens[pos.i]; }
  function expect(tokens, pos, t) {
    if (!tokens[pos.i] || tokens[pos.i].t !== t) {
      throw new FormulaError('#VALEUR!');
    }
    pos.i++;
  }

  function parseExpr(cells, tokens, pos, seen) {
    var v = parseTerm(cells, tokens, pos, seen);
    while (peek(tokens, pos) &&
           (peek(tokens, pos).t === '+' ||
            peek(tokens, pos).t === '-')) {
      var op = tokens[pos.i++].t;
      var r = parseTerm(cells, tokens, pos, seen);
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  function parseTerm(cells, tokens, pos, seen) {
    var v = parseFactor(cells, tokens, pos, seen);
    while (peek(tokens, pos) &&
           (peek(tokens, pos).t === '*' ||
            peek(tokens, pos).t === '/')) {
      var op = tokens[pos.i++].t;
      var r = parseFactor(cells, tokens, pos, seen);
      if (op === '/') {
        if (r === 0) throw new FormulaError('#DIV/0!');
        v = v / r;
      } else v = v * r;
    }
    return v;
  }
  // Signe unaire moins prioritaire que ^ : =-2^2 vaut -4
  // (convention maths), =(-2)^2 vaut 4, =2^-2 vaut 0,25.
  function parseFactor(cells, tokens, pos, seen) {
    if (peek(tokens, pos) && peek(tokens, pos).t === '-') {
      pos.i++;
      return -parseFactor(cells, tokens, pos, seen);
    }
    if (peek(tokens, pos) && peek(tokens, pos).t === '+') {
      pos.i++;
      return parseFactor(cells, tokens, pos, seen);
    }
    var v = parseAtom(cells, tokens, pos, seen);
    if (peek(tokens, pos) && peek(tokens, pos).t === '^') {
      pos.i++;
      v = Math.pow(v, parseFactor(cells, tokens, pos, seen));
    }
    if (peek(tokens, pos) && peek(tokens, pos).t === '%') {
      pos.i++;
      v = v / 100;
    }
    return v;
  }

  // Valeur numérique d'une cellule référencée : vide = 0,
  // texte = #VALEUR!, erreur propagée.
  function cellNumber(cells, ref, seen) {
    var r = evalCell(cells, ref, seen);
    if (r.error) throw new FormulaError(r.error);
    if (r.value === null) return 0;
    if (typeof r.value !== 'number') {
      throw new FormulaError('#VALEUR!');
    }
    return r.value;
  }

  function rangeValues(cells, from, to, seen) {
    var a = parseRef(from), b = parseRef(to);
    if (!a || !b) throw new FormulaError('#REF!');
    var out = [];
    for (var row = Math.min(a.row, b.row);
         row <= Math.max(a.row, b.row); row++) {
      for (var col = Math.min(a.col, b.col);
           col <= Math.max(a.col, b.col); col++) {
        var ref = colName(col) + row;
        var r = evalCell(cells, ref, seen);
        if (r.error) throw new FormulaError(r.error);
        if (typeof r.value === 'number') out.push(r.value);
      }
    }
    return out;
  }

  function parseAtom(cells, tokens, pos, seen) {
    var tok = tokens[pos.i];
    if (!tok) throw new FormulaError('#VALEUR!');
    if (tok.t === 'num') { pos.i++; return tok.v; }
    if (tok.t === '(') {
      pos.i++;
      var v = parseExpr(cells, tokens, pos, seen);
      expect(tokens, pos, ')');
      return v;
    }
    if (tok.t === 'ref') {
      pos.i++;
      if (peek(tokens, pos) && peek(tokens, pos).t === ':') {
        // Plage hors fonction : pas de sens en scalaire.
        throw new FormulaError('#VALEUR!');
      }
      return cellNumber(cells, tok.v, seen);
    }
    if (tok.t === 'name') {
      var fn = FUNCTIONS[tok.v];
      if (!fn) throw new FormulaError('#NOM?');
      pos.i++;
      expect(tokens, pos, '(');
      var values = [];
      if (!(peek(tokens, pos) && peek(tokens, pos).t === ')')) {
        for (;;) {
          var t2 = peek(tokens, pos), t3 = tokens[pos.i + 1];
          if (t2 && t2.t === 'ref' && t3 && t3.t === ':') {
            pos.i += 2;
            var end = tokens[pos.i];
            if (!end || end.t !== 'ref') {
              throw new FormulaError('#REF!');
            }
            pos.i++;
            values = values.concat(
              rangeValues(cells, t2.v, end.v, seen));
          } else {
            values.push(parseExpr(cells, tokens, pos, seen));
          }
          var sep = peek(tokens, pos);
          if (sep && (sep.t === ';' || sep.t === ',')) {
            pos.i++;
            continue;
          }
          break;
        }
      }
      expect(tokens, pos, ')');
      return applyFunction(fn, values);
    }
    throw new FormulaError('#VALEUR!');
  }

  function applyFunction(fn, values) {
    var i, sum = 0;
    if (fn === 'count') return values.length;
    if (!values.length) {
      if (fn === 'sum') return 0;
      throw new FormulaError('#DIV/0!');
    }
    if (fn === 'product') {
      var p = 1;
      for (i = 0; i < values.length; i++) p *= values[i];
      return p;
    }
    if (fn === 'min') return Math.min.apply(null, values);
    if (fn === 'max') return Math.max.apply(null, values);
    for (i = 0; i < values.length; i++) sum += values[i];
    return fn === 'avg' ? sum / values.length : sum;
  }

  function formatValue(result) {
    if (!result) return '';
    if (result.error) return result.error;
    if (result.value === null) return '';
    if (typeof result.value === 'number') {
      var v = Math.round(result.value * 1e10) / 1e10;
      return String(v).replace('.', ',');
    }
    return String(result.value);
  }

  var api = {
    KINDS: KINDS, parseSpace: parseSpace,
    serializeSpace: serializeSpace, newId: newId,
    normalizeRef: normalizeRef, colName: colName,
    colIndex: colIndex, parseRef: parseRef,
    evalCell: evalCell, formatValue: formatValue
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.PixelOffice = api;
})(typeof window !== 'undefined' ? window : globalThis);
