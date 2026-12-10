/* Division advance — one page for the seven Malda Zone division sheets.
   Old adv_*.html URLs redirect here with ?div=.
   Login office scope is unchanged: these pages never called MzoScope, and the
   Buniadpur cost-centre codes would hide rows for a scoped user, so this page
   does not filter by login scope either.
   The published CSVs are not DataHub keys (mzo_data_hub.js is left alone). */
(function () {
  'use strict';

  var DIVISIONS = [
    { id: 'malda', label: 'Malda', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQHtBkI-9-cafLDNyCNtbnHX0B65dCawQHoO8oiFYQzeWBxu0u4VBXCqR5zgj5ylceF3piSl8rnholp/pub?gid=98784562&single=true&output=csv' },
    { id: 'chanchal', label: 'Chanchal', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQ6XAKcdyjGWhdxB7FPTwzlEUN5fgLXFuLE_8VSSsiGvbfcY4uLPY8zzlnMmqAqEeF7J6FQqW26R-jr/pub?gid=98784562&single=true&output=csv' },
    { id: 'gazole', label: 'Gazole', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQeQ8Rj3WDvBw5FEYP2rYbRV7p0HvnxuXfBlfpTtJY_K-rnYCNoMsFM426rrGsK5tYMLmhK2LnJ1HP-/pub?gid=98784562&single=true&output=csv' },
    { id: 'islampur', label: 'Islampur', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTsXWZdt0B4LpbxbstdJv564CnjEBMCC_HwlssthZCXLTKpUFkF_dhQtEpN0KYD-eKiClTwA2WOhSB-/pub?gid=98784562&single=true&output=csv' },
    { id: 'raiganj', label: 'Raiganj', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vR-jd3bm9BCgUKNQCgr0Lj9paLYQ9oacLPlleCHXrtV1__58NyK_w19hbC4thzgPkdHtIAAP2nrnmyC/pub?gid=98784562&single=true&output=csv' },
    { id: 'balurghat', label: 'Balurghat', mode: 'standard', url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRooKVx76f92WX_Q3j2u4UmA1yXN2cNcwSPVqiFjyY58oTplAg_Ieze4xket4Lq3qHEuLt9js0-kU8a/pub?gid=98784562&single=true&output=csv' },
    {
      id: 'buniadpur',
      label: 'Buniadpur',
      mode: 'buniadpur',
      url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTZPn6CB_cHTFVb8S5vpvaBnczj63fYMTI0RVEdMzVcQ8O6XQi5iwTbMp2xa5vsL6zHGWxezWUSehrN/pub?gid=1865929221&single=true&output=csv',
      vendorUrl: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTZPn6CB_cHTFVb8S5vpvaBnczj63fYMTI0RVEdMzVcQ8O6XQi5iwTbMp2xa5vsL6zHGWxezWUSehrN/pub?gid=1818971964&single=true&output=csv'
    }
  ];

  var COST_CENTER_MAPPING = {
    'C334625010': 'BUNIADPUR 33 KV S/S',
    'C334621010': 'BUNIADPUR CCC',
    'C334620090': 'BUNIADPUR DIV STORE',
    'C334620000': 'BUNIADPUR DIVISION',
    'C334621040': 'GANGARAMPUR CCC',
    'C334625030': 'HARIRAMPUR 33 KV S/S',
    'C334621030': 'HARIRAMPUR CCC',
    'C334625020': 'KUSMANDI 33 KV S/S',
    'C334621020': 'KUSMANDI CCC',
    'C334625050': 'PRAN SAGAR 33 KV S/S',
    'C334625040': 'THENGAPARA 33 KV S/S',
    'C366323010': 'BUNIADPUR 33 KV S/S',
    'C366321010': 'BUNIADPUR CCC',
    'C366320090': 'BUNIADPUR DIV STORE',
    'C366320000': 'BUNIADPUR DIVISION',
    'C366321040': 'GANGARAMPUR CCC',
    'C366323030': 'HARIRAMPUR 33 KV S/S',
    'C366321030': 'HARIRAMPUR CCC',
    'C366323020': 'KUSMANDI 33 KV S/S',
    'C366321020': 'KUSMANDI CCC',
    'C366323060': 'MALIGAON 33 KV S/S',
    'C366323050': 'PRAN SAGAR 33 KV S/S',
    'C366323040': 'THENGAPARA 33 KV S/S'
  };

  var AGE_RANGES = {
    '0-180': { min: 0, max: 180 },
    '181-365': { min: 181, max: 365 },
    '366-730': { min: 366, max: 730 },
    '731-1095': { min: 731, max: 1095 },
    '1096-1460': { min: 1096, max: 1460 },
    '1461-1825': { min: 1461, max: 1825 },
    '1826-max': { min: 1826, max: Infinity }
  };

  var state = {
    division: null,
    allData: [],
    filteredData: [],
    vendorNameMap: {},
    minAge: 0,
    maxAge: 0,
    currentPage: {},
    itemsPerPage: {},
    sortStates: {},
    unitRows: [],
    vendorRows: [],
    materialRows: [],
    detailRows: [],
    detailsSearch: '',
    total: 0
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function isBuniadpur() {
    return state.division && state.division.mode === 'buniadpur';
  }

  function tables() {
    if (isBuniadpur()) {
      return {
        unit: 'bUnitTable',
        vendor: 'bVendorTable',
        material: 'bMaterialTable',
        details: 'bDetailsTable',
        search: 'bDetailsSearchInput'
      };
    }
    return {
      unit: 'unitTable',
      vendor: 'vendorTable',
      material: 'materialTable',
      details: 'detailsTable',
      search: 'detailsSearchInput'
    };
  }

  function vendorField() {
    return isBuniadpur() ? 'Vendor' : 'VendorName';
  }

  function formatCurrency(value) {
    return new Intl.NumberFormat('en-IN', {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2
    }).format(value);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function formatDMY(date) {
    return pad(date.getDate()) + '/' + pad(date.getMonth() + 1) + '/' + date.getFullYear();
  }

  function sheetDate(dateStr, dotted) {
    if (dateStr == null) return null;
    var s = String(dateStr).trim();
    if (!s) return null;
    var parts;
    if (dotted) parts = s.split('.');
    else if (s.indexOf('/') !== -1) parts = s.split('/');
    else parts = s.split('-');
    if (parts.length < 3) return null;
    var day = parseInt(parts[0], 10);
    var month = parseInt(parts[1], 10) - 1;
    var year = parseInt(parts[2], 10);
    if (!isFinite(day) || !isFinite(month) || !isFinite(year)) return null;
    var date = new Date(year, month, day);
    if (isNaN(date.getTime())) return null;
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
    return date;
  }

  function showLoading(message) {
    var spinner = byId('loadingSpinner');
    var text = byId('loadingText');
    if (text) text.textContent = message || '';
    if (spinner) spinner.classList.remove('hidden');
  }

  function hideLoading() {
    var spinner = byId('loadingSpinner');
    if (spinner) spinner.classList.add('hidden');
  }

  function showError(message) {
    hideLoading();
    var box = byId('loadError');
    if (box) {
      box.hidden = false;
      box.textContent = message;
    }
    document.body.dataset.ready = 'error';
    document.body.dataset.error = message;
  }

  function divisionFromQuery() {
    var params = new URLSearchParams(location.search);
    var raw = (params.get('div') || '').trim().toLowerCase();
    if (!raw) return null;
    for (var i = 0; i < DIVISIONS.length; i++) {
      if (DIVISIONS[i].id === raw) return DIVISIONS[i];
    }
    return null;
  }

  function goToDivision(id) {
    var params = new URLSearchParams(location.search);
    if (id) params.set('div', id);
    else params.delete('div');
    var q = params.toString();
    location.href = 'advance_division.html' + (q ? '?' + q : '') + location.hash;
  }

  function fillPicker(note) {
    byId('report').hidden = true;
    var picker = byId('picker');
    picker.hidden = false;
    byId('pickerNote').textContent = note || '';
    var links = byId('pickerLinks');
    links.innerHTML = '';
    DIVISIONS.forEach(function (division) {
      var a = document.createElement('a');
      var params = new URLSearchParams(location.search);
      params.set('div', division.id);
      a.href = 'advance_division.html?' + params.toString();
      a.textContent = division.label;
      links.appendChild(a);
    });
    document.title = 'Advance to Vendor';
    hideLoading();
    document.body.dataset.ready = 'picker';
  }

  function fillDivisionSelect() {
    var select = byId('divisionSelect');
    select.innerHTML = '';
    var all = document.createElement('option');
    all.value = '';
    all.textContent = 'All divisions';
    select.appendChild(all);
    DIVISIONS.forEach(function (division) {
      var option = document.createElement('option');
      option.value = division.id;
      option.textContent = division.label;
      if (state.division && state.division.id === division.id) option.selected = true;
      select.appendChild(option);
    });
  }

  function showReportChrome() {
    byId('picker').hidden = true;
    byId('report').hidden = false;
    byId('standardView').hidden = isBuniadpur();
    byId('buniadpurView').hidden = !isBuniadpur();
    byId('ageSliderBlock').hidden = isBuniadpur();
    byId('ageCheckBlock').hidden = !isBuniadpur();
    byId('pageTitle').textContent = 'Advance to Vendor: ' + state.division.label;
    document.title = 'Advance to Vendor: ' + state.division.label;
    fillDivisionSelect();
  }

  function cleanData(data) {
    if (!isBuniadpur()) {
      return data.map(function (item) {
        var netBalanceValue = typeof item['Net Balance Value'] === 'string'
          ? parseFloat(item['Net Balance Value'].replace(/,/g, ''))
          : item['Net Balance Value'] || 0;
        var netBalanceQty = typeof item['Net Balance Qty'] === 'string'
          ? parseFloat(item['Net Balance Qty'].replace(/,/g, ''))
          : item['Net Balance Qty'] || 0;
        var ageingInDays = typeof item['Ageing in Days'] === 'string'
          ? parseInt(item['Ageing in Days'].replace(/,/g, ''), 10)
          : item['Ageing in Days'] || 0;
        return Object.assign({}, item, {
          'Net Balance Value': netBalanceValue,
          'Net Balance Qty': netBalanceQty,
          'Ageing in Days': ageingInDays
        });
      });
    }
    return data.map(function (item) {
      var netBalanceValue = typeof item['Net Balance Value'] === 'string'
        ? parseFloat(item['Net Balance Value'].replace(/,/g, ''))
        : item['Net Balance Value'] || 0;
      var netBalanceQty = typeof item['Net Balance Qty'] === 'string'
        ? parseFloat(item['Net Balance Qty'].replace(/,/g, ''))
        : item['Net Balance Qty'] || 0;
      var ageingInDays = typeof item['Ageing in Days'] === 'string'
        ? parseInt(item['Ageing in Days'].replace(/,/g, ''), 10)
        : item['Ageing in Days'] || 0;
      var unit = COST_CENTER_MAPPING[item['Cost Centre']] || 'Unknown Unit';
      var vendorCode = item.Vendor != null ? String(item.Vendor).trim() : '';
      var vendorName = state.vendorNameMap[vendorCode] || ('Unknown Vendor (' + vendorCode + ')');
      return Object.assign({}, item, {
        'Net Balance Value': netBalanceValue,
        'Net Balance Qty': netBalanceQty,
        'Ageing in Days': ageingInDays,
        Unit: unit,
        Vendor: vendorName
      });
    });
  }

  function setReportDate(rawRows) {
    var dotted = isBuniadpur();
    var dates = rawRows.map(function (item) {
      return sheetDate(item['Reporting Date'], dotted);
    }).filter(Boolean);
    var maxDate = null;
    dates.forEach(function (date) {
      if (!maxDate || date.getTime() > maxDate.getTime()) maxDate = date;
    });
    var el = byId('reportDate');
    if (maxDate) el.textContent = 'Report updated on: ' + formatDMY(maxDate);
    else el.textContent = '';
  }

  function fillSelect(select, values, allLabel) {
    select.innerHTML = '';
    var all = document.createElement('option');
    all.value = 'all';
    all.textContent = allLabel;
    select.appendChild(all);
    values.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
  }

  function initializeFilters() {
    var units = state.allData.map(function (item) { return item.Unit; }).filter(Boolean);
    units = Array.from(new Set(units)).sort();
    fillSelect(byId('unitFilter'), units, 'All Units');
    updateVendorFilter();
    updateMaterialFilter();
  }

  function updateVendorFilter() {
    var unitValue = byId('unitFilter').value;
    var field = vendorField();
    var vendors = state.allData.filter(function (item) {
      return unitValue === 'all' || item.Unit === unitValue;
    }).map(function (item) {
      return item[field];
    }).filter(Boolean);
    vendors = Array.from(new Set(vendors)).sort();
    fillSelect(byId('vendorFilter'), vendors, 'All Vendors');
  }

  function updateMaterialFilter() {
    var vendorValue = byId('vendorFilter').value;
    var field = vendorField();
    var materials = state.allData.filter(function (item) {
      return vendorValue === 'all' || item[field] === vendorValue;
    }).map(function (item) {
      return item['Material description'];
    }).filter(Boolean);
    materials = Array.from(new Set(materials)).sort();
    fillSelect(byId('materialFilter'), materials, 'All Materials');
  }

  function initializeAgeSlider() {
    var ages = state.allData.map(function (item) { return item['Ageing in Days']; });
    var minAge = _.min(ages);
    var maxAge = _.max(ages);
    state.minAge = minAge == null ? 0 : minAge;
    state.maxAge = maxAge == null ? 0 : maxAge;
    var rangeMax = state.maxAge;
    if (rangeMax <= state.minAge) rangeMax = state.minAge + 1;
    var slider = byId('ageSlider');
    if (slider.noUiSlider) slider.noUiSlider.destroy();
    noUiSlider.create(slider, {
      start: [state.minAge, state.maxAge],
      connect: true,
      range: { min: state.minAge, max: rangeMax },
      step: 1,
      format: {
        to: function (value) { return Math.round(value); },
        from: function (value) { return parseInt(value, 10); }
      }
    });
    updateSliderValues(state.minAge, state.maxAge);
    var sliderReady = false;
    slider.noUiSlider.on('update', _.throttle(function (values) {
      updateSliderValues(values[0], values[1]);
      if (sliderReady) applyFilters();
    }, 100));
    sliderReady = true;
    applyFilters();
  }

  function updateSliderValues(min, max) {
    byId('sliderValues').textContent = min + ' - ' + max + ' days';
  }

  function applyFilters() {
    var unitValue = byId('unitFilter').value;
    var vendorValue = byId('vendorFilter').value;
    var materialValue = byId('materialFilter').value;
    var field = vendorField();
    var selectedAges = [];
    var minAgeValue = 0;
    var maxAgeValue = 0;
    if (isBuniadpur()) {
      selectedAges = Array.from(document.querySelectorAll('input[name="ageFilter"]:checked')).map(function (box) {
        return box.value;
      });
    } else {
      var sliderValues = byId('ageSlider').noUiSlider.get();
      minAgeValue = parseInt(sliderValues[0], 10);
      maxAgeValue = parseInt(sliderValues[1], 10);
    }
    state.filteredData = state.allData.filter(function (item) {
      var unitOk = unitValue === 'all' || item.Unit === unitValue;
      var vendorOk = vendorValue === 'all' || item[field] === vendorValue;
      var materialOk = materialValue === 'all' || item['Material description'] === materialValue;
      if (!unitOk || !vendorOk || !materialOk) return false;
      if (isBuniadpur()) {
        if (!selectedAges.length) return true;
        var age = item['Ageing in Days'];
        return selectedAges.some(function (key) {
          var range = AGE_RANGES[key];
          return age >= range.min && age <= range.max;
        });
      }
      return item['Ageing in Days'] >= minAgeValue && item['Ageing in Days'] <= maxAgeValue;
    });
    if (isBuniadpur()) {
      Object.keys(state.currentPage).forEach(function (key) {
        state.currentPage[key] = 1;
      });
    }
    updateTables();
    updateCapexTotal();
    renderTrend();
  }

  function resetFilters() {
    byId('unitFilter').value = 'all';
    updateVendorFilter();
    byId('vendorFilter').value = 'all';
    updateMaterialFilter();
    byId('materialFilter').value = 'all';
    var search = byId(tables().search);
    if (search) search.value = '';
    state.detailsSearch = '';
    if (isBuniadpur()) {
      document.querySelectorAll('input[name="ageFilter"]').forEach(function (box) {
        box.checked = false;
      });
      applyFilters();
    } else {
      byId('ageSlider').noUiSlider.set([state.minAge, state.maxAge]);
      applyFilters();
    }
  }

  function sortRows(data, column, direction) {
    if (!column) return data;
    var sortKey = column;
    if (column === 'Value (Rs.)') sortKey = 'netBalanceValue';
    if (column === 'Qty') sortKey = 'netBalanceQty';
    if (column === 'Age in Days') sortKey = 'Ageing in Days';
    if (column === 'Unit') sortKey = 'unit';
    if (column === 'Vendor Name') sortKey = 'vendor';
    if (column === 'Material Description') sortKey = 'material';
    return _.orderBy(data, [sortKey], [direction]);
  }

  function prepareRows() {
    var ids = tables();
    state.unitRows = _.chain(state.filteredData)
      .groupBy('Unit')
      .map(function (items, unit) {
        return { unit: unit || 'Unknown', netBalanceValue: _.sumBy(items, 'Net Balance Value') };
      })
      .value();
    state.vendorRows = _.chain(state.filteredData)
      .groupBy(vendorField())
      .map(function (items, vendor) {
        return { vendor: vendor || 'Unknown', netBalanceValue: _.sumBy(items, 'Net Balance Value') };
      })
      .value();
    state.materialRows = _.chain(state.filteredData)
      .groupBy('Material description')
      .map(function (items, material) {
        return {
          material: material || 'Unknown',
          netBalanceQty: _.sumBy(items, 'Net Balance Qty'),
          netBalanceValue: _.sumBy(items, 'Net Balance Value')
        };
      })
      .value();
    if (isBuniadpur()) {
      state.unitRows = sortRows(state.unitRows, state.sortStates[ids.unit].column, state.sortStates[ids.unit].direction);
      state.vendorRows = sortRows(state.vendorRows, state.sortStates[ids.vendor].column, state.sortStates[ids.vendor].direction);
      state.materialRows = sortRows(state.materialRows, state.sortStates[ids.material].column, state.sortStates[ids.material].direction);
      var details = state.filteredData.slice();
      if (state.detailsSearch) {
        var query = state.detailsSearch.toLowerCase();
        details = details.filter(function (item) {
          var projectId = (item['Project ID'] || '').toString().toLowerCase();
          var network = (item.Network || '').toString().toLowerCase();
          var issuedDoc = (item['Issued Document'] || '').toString().toLowerCase();
          return projectId.indexOf(query) !== -1 || network.indexOf(query) !== -1 || issuedDoc.indexOf(query) !== -1;
        });
      }
      state.detailRows = sortRows(details, state.sortStates[ids.details].column, state.sortStates[ids.details].direction);
    } else {
      state.unitRows = _.orderBy(state.unitRows, ['netBalanceValue'], ['desc']);
      state.vendorRows = _.orderBy(state.vendorRows, ['netBalanceValue'], ['desc']);
      state.materialRows = _.orderBy(state.materialRows, ['netBalanceValue'], ['desc']);
      state.detailRows = state.filteredData.slice();
    }
  }

  function showNoDataMessage(tableBody, colspan) {
    var row = document.createElement('tr');
    var cell = document.createElement('td');
    cell.colSpan = colspan;
    cell.className = 'no-data';
    cell.textContent = 'No data available for the selected filters';
    row.appendChild(cell);
    tableBody.appendChild(row);
  }

  function percentCell(percentage) {
    var td = document.createElement('td');
    td.appendChild(document.createTextNode(percentage + '%'));
    var bar = document.createElement('div');
    bar.className = 'percentage-bar';
    bar.style.width = percentage + '%';
    td.appendChild(bar);
    return td;
  }

  function pageSlice(rows, tableId) {
    var start = (state.currentPage[tableId] - 1) * state.itemsPerPage[tableId];
    return rows.slice(start, start + state.itemsPerPage[tableId]);
  }

  function updatePaginationControls(tableId, totalItems) {
    var per = state.itemsPerPage[tableId] || 1;
    var totalPages = Math.ceil(totalItems / per);
    var prefix = tableId.replace('Table', '');
    var pageInfo = byId(prefix + 'PageInfo');
    var prev = byId(prefix + 'PrevPage');
    var next = byId(prefix + 'NextPage');
    if (pageInfo) pageInfo.textContent = 'Page ' + state.currentPage[tableId] + ' of ' + (totalPages || 1);
    if (prev) prev.disabled = state.currentPage[tableId] === 1;
    if (next) next.disabled = state.currentPage[tableId] === totalPages || totalPages === 0;
  }

  function updateSortIcons(tableId) {
    var table = byId(tableId);
    if (!table) return;
    var current = state.sortStates[tableId];
    table.querySelectorAll('th[data-sort-key]').forEach(function (header) {
      var icon = header.querySelector('.sort-icon');
      if (!icon) return;
      icon.classList.remove('fa-sort-up', 'fa-sort-down');
      icon.classList.add('fa-sort');
      header.classList.remove('sorted-asc', 'sorted-desc');
      if (current && current.column === header.dataset.sortKey) {
        icon.classList.remove('fa-sort');
        if (current.direction === 'asc') {
          icon.classList.add('fa-sort-up');
          header.classList.add('sorted-asc');
        } else {
          icon.classList.add('fa-sort-down');
          header.classList.add('sorted-desc');
        }
      }
    });
  }

  function handleSortClick(event) {
    var header = event.currentTarget;
    var sortKey = header.dataset.sortKey;
    var tableId = header.closest('table').id;
    var current = state.sortStates[tableId];
    var direction = 'asc';
    if (current && current.column === sortKey) direction = current.direction === 'asc' ? 'desc' : 'asc';
    state.sortStates[tableId] = { column: sortKey, direction: direction };
    state.currentPage[tableId] = 1;
    updateTables();
  }

  function addSortListeners(tableId) {
    var table = byId(tableId);
    if (!table) return;
    table.querySelectorAll('th[data-sort-key]').forEach(function (header) {
      header.removeEventListener('click', handleSortClick);
      header.addEventListener('click', handleSortClick);
    });
  }

  function appendSummaryRows(tbody, rows, kind, totalValue) {
    rows.forEach(function (item) {
      var percentage = (item.netBalanceValue / totalValue * 100).toFixed(2);
      var row = document.createElement('tr');
      var name = document.createElement('td');
      if (kind === 'unit') name.textContent = item.unit;
      else if (kind === 'vendor') name.textContent = item.vendor;
      else name.textContent = item.material;
      row.appendChild(name);
      if (kind === 'material') {
        var qty = document.createElement('td');
        qty.textContent = item.netBalanceQty.toFixed(2);
        row.appendChild(qty);
      }
      var value = document.createElement('td');
      value.textContent = formatCurrency(item.netBalanceValue);
      row.appendChild(value);
      row.appendChild(percentCell(percentage));
      tbody.appendChild(row);
    });
  }

  function appendTotalRow(tbody, cells) {
    var row = document.createElement('tr');
    row.className = 'total-row';
    cells.forEach(function (text) {
      var td = document.createElement('td');
      td.textContent = text;
      row.appendChild(td);
    });
    tbody.appendChild(row);
  }

  function updateUnitTable() {
    var id = tables().unit;
    var tbody = byId(id).querySelector('tbody');
    tbody.innerHTML = '';
    if (!state.unitRows.length) {
      showNoDataMessage(tbody, 4);
      if (isBuniadpur()) finishBuniadpurTable(id, 0);
      return;
    }
    var totalValue = _.sumBy(state.unitRows, 'netBalanceValue');
    state.unitTotalText = formatCurrency(totalValue);
    var view = isBuniadpur() ? pageSlice(state.unitRows, id) : state.unitRows;
    appendSummaryRows(tbody, view, 'unit', totalValue);
    appendTotalRow(tbody, ['Total', state.unitTotalText, '100%']);
    if (isBuniadpur()) finishBuniadpurTable(id, state.unitRows.length);
  }

  function updateVendorTable() {
    var id = tables().vendor;
    var tbody = byId(id).querySelector('tbody');
    tbody.innerHTML = '';
    if (!state.vendorRows.length) {
      showNoDataMessage(tbody, 4);
      if (isBuniadpur()) finishBuniadpurTable(id, 0);
      return;
    }
    var totalValue = _.sumBy(state.vendorRows, 'netBalanceValue');
    state.vendorTotalText = formatCurrency(totalValue);
    var view = isBuniadpur() ? pageSlice(state.vendorRows, id) : state.vendorRows;
    appendSummaryRows(tbody, view, 'vendor', totalValue);
    appendTotalRow(tbody, ['Total', state.vendorTotalText, '100%']);
    if (isBuniadpur()) finishBuniadpurTable(id, state.vendorRows.length);
  }

  function updateMaterialTable() {
    var id = tables().material;
    var tbody = byId(id).querySelector('tbody');
    tbody.innerHTML = '';
    if (!state.materialRows.length) {
      showNoDataMessage(tbody, 4);
      if (isBuniadpur()) finishBuniadpurTable(id, 0);
      return;
    }
    var totalValue = _.sumBy(state.materialRows, 'netBalanceValue');
    var totalQty = _.sumBy(state.materialRows, 'netBalanceQty');
    state.materialValueText = formatCurrency(totalValue);
    state.materialQtyText = totalQty.toFixed(2);
    var view = isBuniadpur() ? pageSlice(state.materialRows, id) : state.materialRows;
    appendSummaryRows(tbody, view, 'material', totalValue);
    appendTotalRow(tbody, ['Total', state.materialQtyText, state.materialValueText, '100%']);
    if (isBuniadpur()) finishBuniadpurTable(id, state.materialRows.length);
  }

  function updateDetailsTable() {
    var ids = tables();
    var tbody = byId(ids.details).querySelector('tbody');
    tbody.innerHTML = '';
    var rows = state.detailRows;
    if (!rows.length) {
      showNoDataMessage(tbody, 9);
      if (isBuniadpur()) finishBuniadpurTable(ids.details, 0);
      return;
    }
    var view = isBuniadpur() ? pageSlice(rows, ids.details) : rows;
    view.forEach(function (item) {
      var row = document.createElement('tr');
      var vendor = isBuniadpur() ? (item.Vendor || '') : (item.VendorName || '');
      var cells = [
        item['Project ID'] || '',
        item.Network || '',
        item['Material Code'] || '',
        item['Material description'] || '',
        vendor,
        item['Issued Document'] || '',
        item['Net Balance Qty'] != null && typeof item['Net Balance Qty'].toFixed === 'function'
          ? item['Net Balance Qty'].toFixed(2)
          : '0.00',
        formatCurrency(item['Net Balance Value'] || 0),
        item['Ageing in Days'] || 0
      ];
      cells.forEach(function (text, index) {
        var td = document.createElement('td');
        if (index >= 6) td.className = 'right-align';
        td.textContent = text;
        row.appendChild(td);
      });
      tbody.appendChild(row);
    });
    if (isBuniadpur()) finishBuniadpurTable(ids.details, rows.length);
    else bindStandardSearch();
  }

  function finishBuniadpurTable(tableId, count) {
    updateSortIcons(tableId);
    addSortListeners(tableId);
    updatePaginationControls(tableId, count);
  }

  function bindStandardSearch() {
    var search = byId('detailsSearchInput');
    if (!search) return;
    search.removeEventListener('input', handleStandardSearch);
    search.addEventListener('input', handleStandardSearch);
  }

  function handleStandardSearch(event) {
    var query = event.target.value.toLowerCase().trim();
    byId('detailsTable').querySelectorAll('tbody tr').forEach(function (row) {
      var cells = row.querySelectorAll('td');
      if (cells.length < 6) return;
      var projectId = cells[0].textContent.toLowerCase();
      var network = cells[1].textContent.toLowerCase();
      var issuedDoc = cells[5].textContent.toLowerCase();
      var matches = projectId.indexOf(query) !== -1 || network.indexOf(query) !== -1 || issuedDoc.indexOf(query) !== -1;
      row.style.display = matches ? '' : 'none';
    });
  }

  function handleBuniadpurSearch(event) {
    state.detailsSearch = event.target.value.trim();
    state.currentPage[tables().details] = 1;
    updateTables();
  }

  function updateTables() {
    if (isBuniadpur()) showLoading();
    prepareRows();
    updateUnitTable();
    updateVendorTable();
    updateMaterialTable();
    updateDetailsTable();
    if (isBuniadpur()) hideLoading();
  }

  function updateCapexTotal() {
    var total = _.sumBy(state.filteredData, function (item) {
      return item['Net Balance Value'] || 0;
    });
    state.total = total;
    var totalFormatted = formatCurrency(total);
    var totalCrFormatted = (total / 10000000).toFixed(2);
    var unit = byId('unitFilter').value;
    var vendor = byId('vendorFilter').value;
    var unitWord = isBuniadpur() ? 'Unit' : 'CCC';
    var labels = [
      unit !== 'all' ? unitWord + ': ' + unit : '',
      vendor !== 'all' ? 'Vendor: ' + vendor : ''
    ].filter(Boolean).join(' \u2013 ');
    var card = byId('totalCapexCard');
    card.textContent = 'Total Capex Advance: \u20B9 ' + totalFormatted + ' (' + totalCrFormatted + ' Cr' + (labels ? ' \u2013 ' + labels : '') + ')';
    card.dataset.total = String(total);
    card.dataset.rows = String(state.filteredData.length);
    window.__advanceParity = {
      division: state.division.id,
      mode: state.division.mode,
      rows: state.filteredData.length,
      total: total,
      card: card.textContent.trim(),
      reportDate: byId('reportDate').textContent.trim(),
      unitTotal: state.unitTotalText || '',
      vendorTotal: state.vendorTotalText || '',
      materialQty: state.materialQtyText || '',
      materialValue: state.materialValueText || '',
      trendDates: state.trendDates || []
    };
  }

  function renderTrend() {
    var panel = byId('trendPanel');
    panel.innerHTML = '';
    var dotted = isBuniadpur();
    var buckets = {};
    state.filteredData.forEach(function (item) {
      var date = sheetDate(item['Reporting Date'], dotted);
      if (!date) return;
      var key = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
      if (!buckets[key]) buckets[key] = { key: key, date: date, rows: 0, value: 0 };
      var value = item['Net Balance Value'] || 0;
      if (typeof value === 'number' && isFinite(value)) buckets[key].value += value;
      buckets[key].rows += 1;
    });
    var dates = Object.keys(buckets).sort().map(function (key) { return buckets[key]; });
    state.trendDates = dates.map(function (bucket) {
      return { date: formatDMY(bucket.date), rows: bucket.rows, value: bucket.value };
    });
    if (dates.length < 2) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    var title = document.createElement('h2');
    title.textContent = 'Net balance by report date';
    panel.appendChild(title);
    var table = document.createElement('table');
    table.id = 'trendTable';
    var thead = document.createElement('thead');
    var headRow = document.createElement('tr');
    ['Report date', 'Net balance (Rs.)'].forEach(function (label) {
      var th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    dates.forEach(function (bucket) {
      var row = document.createElement('tr');
      [formatDMY(bucket.date), formatCurrency(bucket.value)].forEach(function (text) {
        var td = document.createElement('td');
        td.textContent = text;
        row.appendChild(td);
      });
      tbody.appendChild(row);
    });
    table.appendChild(tbody);
    panel.appendChild(table);
  }

  function summarySheet(kind) {
    var rows = kind === 'unit' ? state.unitRows : kind === 'vendor' ? state.vendorRows : state.materialRows;
    var totalValue = _.sumBy(rows, 'netBalanceValue');
    if (kind === 'material') {
      var totalQty = _.sumBy(rows, 'netBalanceQty');
      var body = rows.map(function (item) {
        var percentage = totalValue ? (item.netBalanceValue / totalValue * 100).toFixed(2) : '0.00';
        return [item.material, item.netBalanceQty.toFixed(2), formatCurrency(item.netBalanceValue), percentage + '%'];
      });
      body.push(['Total', totalQty.toFixed(2), formatCurrency(totalValue), '100%']);
      return { name: 'Material', headers: ['Material Description', 'Qty', 'Value (Rs.)', '%'], rows: body };
    }
    var nameHeader = kind === 'unit' ? 'Unit' : 'Vendor Name';
    var bodyRows = rows.map(function (item) {
      var percentage = totalValue ? (item.netBalanceValue / totalValue * 100).toFixed(2) : '0.00';
      return [kind === 'unit' ? item.unit : item.vendor, formatCurrency(item.netBalanceValue), percentage + '%'];
    });
    bodyRows.push(['Total', formatCurrency(totalValue), '100%']);
    return {
      name: kind === 'unit' ? 'Unit' : 'Vendor',
      headers: [nameHeader, 'Value (Rs.)', '%'],
      rows: bodyRows
    };
  }

  function detailSheet() {
    var rows = state.detailRows.map(function (item) {
      var vendor = isBuniadpur() ? (item.Vendor || '') : (item.VendorName || '');
      var qty = item['Net Balance Qty'] != null && typeof item['Net Balance Qty'].toFixed === 'function'
        ? item['Net Balance Qty'].toFixed(2)
        : '0.00';
      return [
        item['Project ID'] || '',
        item.Network || '',
        item['Material Code'] || '',
        item['Material description'] || '',
        vendor,
        item['Issued Document'] || '',
        qty,
        formatCurrency(item['Net Balance Value'] || 0),
        item['Ageing in Days'] || 0
      ];
    });
    return {
      name: 'Details',
      headers: ['Project ID', 'Network', 'Material Code', 'Material description', 'Vendor Name', 'Issued Document', 'Qty', 'Value (Rs.)', 'Age in Days'],
      rows: rows
    };
  }

  function writeWorkbook(sheets, filename) {
    var wb = XLSX.utils.book_new();
    sheets.forEach(function (sheet) {
      var aoa = [sheet.headers].concat(sheet.rows);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheet.name);
    });
    XLSX.writeFile(wb, filename);
  }

  function fileDate() {
    return new Date().toISOString().slice(0, 10);
  }

  function downloadTable(kind) {
    var built = kind === 'details' ? detailSheet() : summarySheet(kind);
    var prefix = { unit: 'Unit_Wise', vendor: 'Vendor_Wise', material: 'Material_Wise', details: 'Details' }[kind];
    writeWorkbook([built], prefix + '_' + fileDate() + '.xlsx');
  }

  function exportAll() {
    if (!state.division || !state.allData.length) return;
    writeWorkbook(
      [summarySheet('unit'), summarySheet('vendor'), summarySheet('material'), detailSheet()],
      'Advance_' + state.division.label + '_' + fileDate() + '.xlsx'
    );
  }

  function changePage(tableId, direction) {
    var count = 0;
    var ids = tables();
    if (tableId === ids.unit) count = state.unitRows.length;
    else if (tableId === ids.vendor) count = state.vendorRows.length;
    else if (tableId === ids.material) count = state.materialRows.length;
    else count = state.detailRows.length;
    var totalPages = Math.ceil(count / state.itemsPerPage[tableId]);
    state.currentPage[tableId] += direction;
    if (state.currentPage[tableId] < 1) state.currentPage[tableId] = 1;
    if (totalPages && state.currentPage[tableId] > totalPages) state.currentPage[tableId] = totalPages;
    if (tableId === ids.unit) updateUnitTable();
    else if (tableId === ids.vendor) updateVendorTable();
    else if (tableId === ids.material) updateMaterialTable();
    else updateDetailsTable();
  }

  function showTab(tabId) {
    document.querySelectorAll('#buniadpurView .tab-content').forEach(function (content) {
      content.classList.add('hidden');
    });
    document.querySelectorAll('#buniadpurView .tab-button').forEach(function (button) {
      button.classList.remove('active');
    });
    byId(tabId).classList.remove('hidden');
    var active = document.querySelector('#buniadpurView .tab-button[data-tab-target="' + tabId + '"]');
    if (active) active.classList.add('active');
    ['bUnitPagination', 'bVendorPagination', 'bMaterialPagination', 'bDetailsPagination'].forEach(function (id) {
      byId(id).style.display = 'none';
    });
    var searchBox = byId('bDetailsSearchBox');
    if (tabId === 'detailsTab') {
      searchBox.classList.remove('hidden');
      byId('bDetailsPagination').style.display = 'flex';
      updateDetailsTable();
    } else {
      searchBox.classList.add('hidden');
    }
    if (tabId === 'unitTab') {
      byId('bUnitPagination').style.display = 'flex';
      updateUnitTable();
    } else if (tabId === 'vendorTab') {
      byId('bVendorPagination').style.display = 'flex';
      updateVendorTable();
    } else if (tabId === 'materialTab') {
      byId('bMaterialPagination').style.display = 'flex';
      updateMaterialTable();
    }
  }

  function toggleCardBody(event) {
    if (event.target.closest('.download-icon')) return;
    var header = event.currentTarget;
    var target = byId(header.getAttribute('data-target'));
    var expanding = target.classList.contains('collapsed');
    header.classList.toggle('collapsed');
    target.classList.toggle('collapsed');
    if (header.getAttribute('data-target') === 'detailsTableContainer') {
      var searchBox = byId('detailsSearchBox');
      if (expanding) {
        searchBox.style.display = 'block';
        setTimeout(function () {
          header.scrollIntoView({ behavior: 'smooth', block: 'start' });
          window.scrollBy(0, -80);
        }, 300);
      } else {
        searchBox.style.display = 'none';
        byId('detailsSearchInput').value = '';
        applyFilters();
      }
    }
  }

  function openAdvanceDb() {
    return new Promise(function (resolve) {
      if (!window.indexedDB) return resolve(null);
      var req;
      try { req = indexedDB.open('MZODashboardData', 1); }
      catch (e) { return resolve(null); }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (db && !db.objectStoreNames.contains('datasets')) db.createObjectStore('datasets');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
    });
  }

  function idbGet(key) {
    return openAdvanceDb().then(function (db) {
      if (!db || !db.objectStoreNames.contains('datasets')) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('datasets', 'readonly');
          var req = tx.objectStore('datasets').get(key);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    });
  }

  function idbPut(key, text) {
    try { localStorage.setItem('mzo_hub_fetched_' + key, new Date().toDateString()); } catch (e) {}
    return openAdvanceDb().then(function (db) {
      if (!db || !db.objectStoreNames.contains('datasets')) return text;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('datasets', 'readwrite');
          tx.objectStore('datasets').put(text, key);
          tx.oncomplete = function () { resolve(text); };
          tx.onerror = function () { resolve(text); };
        } catch (e) { resolve(text); }
      });
    });
  }

  function parseText(text, options) {
    return Papa.parse(text, Object.assign({
      header: true,
      skipEmptyLines: true
    }, options || {}));
  }

  function readSheet(url, cacheKey, options) {
    var loader = (window.MzoErrors && MzoErrors.fetchText)
      ? MzoErrors.fetchText(url, { timeoutMs: 25000 })
      : fetch(url, { cache: 'no-store' }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.text();
        });
    return loader.then(function (text) {
      return idbPut(cacheKey, text).then(function () { return parseText(text, options); });
    }).catch(function (err) {
      return idbGet(cacheKey).then(function (cached) {
        var problem = window.MzoErrors && MzoErrors.sheetProblem
          ? MzoErrors.sheetProblem(cached)
          : (!cached || !String(cached).trim());
        if (!cached || problem) throw err;
        var saved = '';
        try { saved = localStorage.getItem('mzo_hub_fetched_' + cacheKey) || ''; } catch (e) {}
        if (window.MzoErrors && MzoErrors.showErrorCard) {
          MzoErrors.showErrorCard({
            savedOn: saved,
            onRetry: function () { loadData(); }
          });
        }
        return parseText(String(cached), options);
      });
    });
  }

  function initBuniadpurState() {
    ['bUnitTable', 'bVendorTable', 'bMaterialTable', 'bDetailsTable'].forEach(function (id) {
      state.currentPage[id] = 1;
    });
    state.itemsPerPage = {
      bUnitTable: 10,
      bVendorTable: 10,
      bMaterialTable: 10,
      bDetailsTable: 20
    };
    state.sortStates = {
      bUnitTable: { column: 'netBalanceValue', direction: 'desc' },
      bVendorTable: { column: 'netBalanceValue', direction: 'desc' },
      bMaterialTable: { column: 'netBalanceValue', direction: 'desc' },
      bDetailsTable: { column: 'Net Balance Value', direction: 'desc' }
    };
    state.detailsSearch = '';
  }

  function onData(rawRows) {
    state.allData = cleanData(rawRows);
    state.filteredData = state.allData.slice();
    setReportDate(rawRows);
    initializeFilters();
    if (isBuniadpur()) {
      updateTables();
      updateCapexTotal();
      renderTrend();
      showTab('unitTab');
    } else {
      initializeAgeSlider();
      updateTables();
      updateCapexTotal();
      renderTrend();
    }
    hideLoading();
    document.body.dataset.ready = '1';
  }

  function loadData() {
    showLoading();
    var chain = Promise.resolve();
    if (isBuniadpur()) {
      chain = readSheet(state.division.vendorUrl, 'ADVANCE_buniadpur_vendors', {}).then(function (results) {
        state.vendorNameMap = {};
        results.data.forEach(function (item) {
          if (item.VENDOR_NO && item.NAME) {
            state.vendorNameMap[String(item.VENDOR_NO).trim()] = String(item.NAME).trim();
          }
        });
        showLoading();
      });
    }
    chain.then(function () {
      return readSheet(state.division.url, 'ADVANCE_' + state.division.id, { dynamicTyping: true, delimiter: ',' });
    }).then(function (results) {
      if (isBuniadpur()) showLoading();
      onData(results.data || []);
    }).catch(function (error) {
      console.error(error);
      hideLoading();
      if (window.MzoErrors && MzoErrors.showErrorCard) {
        MzoErrors.showErrorCard({ onRetry: function () { loadData(); }, home: true });
      } else {
        showError('Something went wrong');
      }
    });
  }

  function bindEvents() {
    byId('divisionSelect').addEventListener('change', function () {
      goToDivision(this.value);
    });
    byId('exportAll').addEventListener('click', exportAll);
    byId('unitFilter').addEventListener('change', function () {
      updateVendorFilter();
      updateMaterialFilter();
      applyFilters();
    });
    byId('vendorFilter').addEventListener('change', function () {
      updateMaterialFilter();
      applyFilters();
    });
    byId('materialFilter').addEventListener('change', applyFilters);
    byId('resetFilters').addEventListener('click', resetFilters);
    document.querySelectorAll('input[name="ageFilter"]').forEach(function (box) {
      box.addEventListener('change', applyFilters);
    });
    document.querySelectorAll('#standardView .card-header').forEach(function (header) {
      header.addEventListener('click', toggleCardBody);
    });
    document.querySelectorAll('.download-icon').forEach(function (icon) {
      icon.addEventListener('click', function (event) {
        event.stopPropagation();
        downloadTable(icon.getAttribute('data-table'));
      });
    });
    document.querySelectorAll('#buniadpurView .tab-button').forEach(function (button) {
      button.addEventListener('click', function () {
        showTab(button.dataset.tabTarget);
      });
    });
    [
      ['bUnitPrevPage', 'bUnitTable', -1],
      ['bUnitNextPage', 'bUnitTable', 1],
      ['bVendorPrevPage', 'bVendorTable', -1],
      ['bVendorNextPage', 'bVendorTable', 1],
      ['bMaterialPrevPage', 'bMaterialTable', -1],
      ['bMaterialNextPage', 'bMaterialTable', 1],
      ['bDetailsPrevPage', 'bDetailsTable', -1],
      ['bDetailsNextPage', 'bDetailsTable', 1]
    ].forEach(function (spec) {
      byId(spec[0]).addEventListener('click', function () {
        changePage(spec[1], spec[2]);
      });
    });
    byId('bDetailsSearchInput').addEventListener('input', handleBuniadpurSearch);
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (typeof Papa === 'undefined' || typeof _ === 'undefined' || typeof XLSX === 'undefined') {
      showError('This page could not load its libraries.');
      return;
    }
    bindEvents();
    var division = divisionFromQuery();
    var requested = (new URLSearchParams(location.search).get('div') || '').trim();
    if (!division) {
      fillPicker('');
      return;
    }
    state.division = division;
    if (isBuniadpur()) initBuniadpurState();
    showReportChrome();
    loadData();
  });
})();
