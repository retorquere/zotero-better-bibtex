from numerizer import numerize
import steps.zotero as zotero
import steps.rdp as rdp
from munch import *
from behave import given, when, then
import behave
import urllib.request
import json
import time
import os
from hamcrest import assert_that, equal_to
from steps.utils import assert_equal_diff, expand_scenario_variables
import steps.citations as citations
import steps.utils as utils
import steps.zotero as zotero
import glob
import subprocess, shlex, shutil
import io
import zipfile
import html, re
import timeit
import platform
import pytablewriter
import requests

from contextlib import contextmanager

from io import StringIO
from ruamel.yaml import YAML
yaml = YAML(typ='safe')
yaml.default_flow_style = False
yaml.constructor.add_constructor('tag:yaml.org,2002:timestamp', lambda loader, node: loader.construct_scalar(node))

import pathlib
from pathlib import Path
for d in pathlib.Path(__file__).resolve().parents:
  if os.path.exists(os.path.join(d, 'behave.ini')):
    ROOT = d
    break

@given(u'I set the temp directory to {value}')
def step_impl(context, value):
  context.tmpDir = os.path.join(ROOT, json.loads(value))
  if os.path.isdir(context.tmpDir):
    for f in glob.glob(os.path.join(context.tmpDir, '*')):
      os.remove(f)
  else:
    os.mkdir(context.tmpDir)

@when(u'I create preference override {value}')
def step_impl(context, value):
  override = json.loads(value)
  assert override.startswith('~/'), override
  override = os.path.join(context.tmpDir, override[2:])
  with open(override, 'w') as f:
    json.dump({'override': { 'preferences': {} }}, f)
  context.preferenceOverride = override

@when(u'I remove preference override {value}')
def step_impl(context, value):
  override = json.loads(value)
  assert override.startswith('~/'), override
  override = os.path.join(context.tmpDir, override[2:])
  assert override == context.preferenceOverride, [ override, context.preferenceOverride ]
  os.remove(override)

@step('I set preference override {pref} to {value}')
def step_impl(context, pref, value):
  assert pref.startswith('.'), pref
  pref = pref[1:]

  value = json.loads(value)
  # bit of a cheat...
  if pref.endswith('.postscript'):
    value = expand_scenario_variables(context, value)
  with open(context.preferenceOverride) as f:
    override = json.load(f)
  override['override']['preferences'][pref] = value
  with open(context.preferenceOverride, 'w') as f:
    json.dump(override, f)

@step('I set export option {option} to {value}')
def step_impl(context, option, value):
  value = json.loads(value)
  assert type(value) == bool, value
  context.displayOptions[option] = value

@step('I set preference {pref} to {value}')
def step_impl(context, pref, value):
  value = json.loads(value)
  # bit of a cheat...
  if pref.endswith('.postscript'):
    value = expand_scenario_variables(context, value)
  context.zotero.preferences[pref] = value

@step(r'I restart Zotero with "{db}"')
def step_impl(context, db):
  context.zotero.restart(timeout=context.timeout, db=db)

@step(r'I select the library named {library}')
def step_impl(context, library):
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.selectLibrary(library)', library = json.loads(library))

@step(r'I restart Zotero with profile "{profile}"')
def step_impl(context, profile):
  context.zotero.restart(timeout=context.timeout, profile=profile)

@step(r'I restart Zotero')
def step_impl(context):
  context.zotero.restart(timeout=context.timeout)

@step(r'I apply the preferences from "{source}"')
def step_impl(context, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  assert_that(context.zotero.import_file(context, source, items=False), equal_to(0))

@step('I compile "{source}" to "{target}" it should match "{baseline}" with {n} citations')
def step_impl(context, source, target, baseline, n):
  source = os.path.join('test/fixtures', expand_scenario_variables(context, source))
  baseline = os.path.join('test/fixtures', expand_scenario_variables(context, baseline))
  n = int(n)

  target = expand_scenario_variables(context, target)
  assert target.startswith('~/'), target
  target = os.path.join(context.tmpDir, target[2:])

  lua = 'site/content/exporting/zotero.lua'
  client = context.config.userdata.get('client', 'zotero')

  result = subprocess.run(
    f'pandoc -s --metadata=zotero_client:{client} --lua-filter={shlex.quote(lua)} -o {shlex.quote(target)} {shlex.quote(source)}',
    shell=True,
    check=True,
    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
  )

  match pathlib.Path(baseline).suffix:
    case '.odt':
      assert_equal_diff(citations.odt(baseline, n), citations.odt(target, n))
    case '.docx':
      assert_equal_diff(citations.docx(baseline, n), citations.docx(target, n))
    case _:
      raise AssertionError(f'Unexpected file extension on {baseline}')

@step(r'I install "{source}" in the better bibtex directory as "{target}"')
def step_impl(context, source, target):
  source = expand_scenario_variables(context, source)
  shutil.copyfile(os.path.join('test/fixtures', source), os.path.join(context.zotero.profile.path, 'zotero/better-bibtex', target))

@step(r'I import {references:d} references from "{source}"')
def step_impl(context, references, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  imported = context.zotero.import_file(context, source)
  if references != 0:
    assert_that(imported, equal_to(references))

@step(r'I import 1 reference from "{source}" into "{collection}"')
def step_impl(context, source, collection):
  source = expand_scenario_variables(context, source)
  context.imported = source
  assert_that(context.zotero.import_file(context, source, collection), equal_to(1))

@step(r'I import 1 reference from "{source}"')
def step_impl(context, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  assert_that(context.zotero.import_file(context, source), equal_to(1))

@given(u'I import 1 reference with 1 attachment from "{source}"')
def step_impl(context, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  assert_that(context.zotero.import_file(context, source), equal_to(1))

@step(r'I import {references:d} references with {attachments:d} attachments from "{source}" into a new collection')
def step_impl(context, references, attachments, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  imported = context.zotero.import_file(context, source, True)
  if references != 0:
    assert_that(imported, equal_to(references))

@step(r'I import {references:d} references from "{source}" into a new collection')
def step_impl(context, references, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  imported = context.zotero.import_file(context, source, True)
  if references != 0:
    assert_that(imported, equal_to(references))

@step(r'I import {references:d} references with {attachments:d} attachments from "{source}"')
def step_impl(context, references, attachments, source):
  source = expand_scenario_variables(context, source)
  context.imported = source
  imported = context.zotero.import_file(context, source)
  if references != 0:
    assert_that(imported, equal_to(references))

@step(r'I export the library {n:d} times using "{translator}"')
def step_impl(context, n, translator):
  timeit.timeit(lambda: export_library(context, translator = translator), number=n)

def export_library(context, translator='BetterBibTeX JSON', collection=None, expected=None, output=None, displayOption=None, timeout=None, resetCache=False):
  if expected is not None:
    expected = expand_scenario_variables(context, expected)
  displayOptions = { **context.displayOptions }
  if displayOption: displayOptions[displayOption] = True
  if output:
    assert output.startswith('~/'), output
    output = os.path.join(context.tmpDir, output[2:])

  start = time.time()
  context.zotero.export_library(
    displayOptions = displayOptions,
    translator = translator,
    output = output,
    expected = expected,
    resetCache = resetCache,
    collection = collection
  )
  runtime = time.time() - start

  if timeout is not None:
    assert(runtime < timeout), f'Export runtime of {runtime} exceeded set maximum of {timeout}'

@then(u'a quick-copy using "{translator}" should match {path}')
def step_impl(context, translator, path):
  context.zotero.quick_copy(translator=translator, expected=expand_scenario_variables(context, json.loads(path)), itemIDs=context.selected)

@then(u'an export to "{output}" using "{translator}" should match {path}')
def step_impl(context, output, translator, path):
  export_library(context,
    translator=translator,
    expected=json.loads(path),
    output=output
  )

@step(u'an auto-export to "{output}" using "{translator}" should match {expected}')
def step_impl(context, translator, output, expected):
  export_library(context,
    translator=translator,
    expected=json.loads(expected),
    output=output,
    displayOption='keepUpdated',
    resetCache = True
  )

@then(u'an auto-export of "{collection}" to "{output}" using "{translator}" should match {expected}')
def step_impl(context, translator, collection, output, expected):
  export_library(context,
    displayOption = 'keepUpdated',
    translator = translator,
    collection = collection,
    output = output,
    expected = json.loads(expected),
    resetCache = True
  )

@step('an export using "{translator}" should match "{expected}", but take no more than {seconds:d} seconds')
def step_impl(context, translator, expected, seconds):
  export_library(context,
    translator = translator,
    expected = expected,
    timeout = seconds
  )

def parse_json(text):
  try:
    json.loads(text)
    return True
  except:
    return False

@step('an export using "{translator}" with {displayOption} on should match {expected}')
def step_impl(context, translator, displayOption, expected):
  assert parse_json(expected), expected

  export_library(context,
    displayOption = displayOption,
    translator = translator,
    expected = json.loads(expected)
  )

@step('an export using "{translator}" should match "{expected}"')
def step_impl(context, translator, expected):
  export_library(context,
    translator = translator,
    expected = expected
  )

@step('"{fixture}" compiles with hayagriva')
def step_impl(context, fixture):
  fixture_path = os.path.join(ROOT, 'test/fixtures', expand_scenario_variables(context, fixture))
  baseline_path = fixture_path.replace('.hayagriva.yml', '.hayagriva.reference.apa')

  result = subprocess.run(
    ['hayagriva', fixture_path, 'reference', '--style', 'apa', '--no-fmt'],
    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
  )

  assert result.returncode == 0, f'hayagriva failed on {fixture_path}:\n{result.stdout}'

  # Write reference output to exported directory for inspection
  utils.exported(baseline_path.replace('test/fixtures/', ''), result.stdout)

  assert os.path.exists(baseline_path), f'Baseline file not found: {baseline_path}'
  with open(baseline_path, 'r') as f:
    baseline = f.read()
  assert_equal_diff(baseline, result.stdout)

@step('the library should match "{expected}"')
def step_impl(context, expected):
  export_library(context, expected = expected)

@step(u'I select the item with a field that {mode} "{value}"')
def step_impl(context, mode, value):
  context.selected += context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.find({[mode]: value})', mode=mode, value=value)
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.select(ids)', ids=context.selected)
  time.sleep(3)

@step(u'I select {n} items with a field that {mode} "{value}"')
def step_impl(context, n, mode, value):
  context.selected += context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.find({[mode]: value}, n)', mode=mode, value=value, n=int(n))
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.select(ids)', ids=context.selected)
  time.sleep(3)

@step(u'I select all items')
def step_impl(context):
  context.selected = context.zotero.execute('return await Zotero.Items.getAll(Zotero.Libraries.userLibraryID, true, false, true)')
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.select(ids)', ids=context.selected)
  time.sleep(3)

@when(u'I remove all items from "{collection}"')
def step_impl(context, collection):
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.clearCollection(path)', path=collection)

@when(u'I remove the selected item')
def step_impl(context):
  assert len(context.selected) == 1, context.selected
  context.zotero.execute('await Zotero.Items.trashTx([id])', id=context.selected[0])

@step(u'I remove all items')
def step_impl(context):
  context.zotero.execute('''
    await Zotero.Items.trashTx(await Zotero.Items.getAll(await Zotero.Libraries.userLibraryID, false, false, true))
    await Zotero.Items.emptyTrash(Zotero.Libraries.userLibraryID)
  ''')

@when(u'I remove the selected items')
def step_impl(context):
  assert len(context.selected) > 0, context.selected
  context.zotero.execute('await Zotero.Items.trashTx(ids)', ids=context.selected)

@when(u'I merge the selected items')
def step_impl(context):
  assert len(context.selected) > 1, context.selected
  context.zotero.execute('''
    try {
      return await Zotero.BetterBibTeX.TestSupport.merge(selected)
    } catch (err) {
      Zotero.debug('oops on merge')
      Zotero.debug(`${err}`)
      Zotero.debug(err.stack)
      throw err
    }
  ''', selected=context.selected)

@when(u'I empty the trash')
def step_impl(context):
  context.zotero.execute('await Zotero.Items.emptyTrash(Zotero.Libraries.userLibraryID)')

@step(u'I pick "{title}" for CAYW')
def step_impl(context, title):
  pick = zotero.Pick(id = context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.find({contains: title})', title=title))
  assert pick['id'] is not None, 'no item picked'

  pick[context.table.headings[0]] = context.table.headings[1]
  for row in context.table:
    pick[row[0]] = row[1]
  context.picked.append(dict(pick))

@step(u'I set CAYW pick options to {options}')
def step_impl(context, options):
  context.caywOptions = json.loads(options)

@step(u'I set CAYW pick options')
def step_impl(context):
  context.caywOptions = {}
  context.caywOptions[context.table.headings[0]] = context.table.headings[1]
  for row in context.table:
    context.caywOptions[row[0]] = row[1]

@then(u'the picks for "{fmt}" should be "{expected}"')
def step_impl(context, fmt, expected):
  found = context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.pick(fmt, picks, options)', fmt=fmt, picks=context.picked, options=context.caywOptions)
  assert_equal_diff(expected, found)

def show(obj):
  stream = StringIO()
  yaml.dump(obj, stream)
  return '\n' + stream.getvalue()

@then(u'the translated picks should include {n:d} item matching "{title}" and omit notes')
def step_impl(context, n, title):
  found = context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.pick("translate", picks, options)', picks=context.picked, options=context.caywOptions)
  try:
    exported = json.loads(found)
    items = exported.get('items', []) if isinstance(exported, dict) else []

    assert len(items) == n, show({ 'error': 'number of items', 'expected': n, 'found': len(items) })
    assert any(title in item.get('title', '') for item in items), show({ 'error': 'title mismatch', 'title': title })
    assert all('notes' not in item or len(item['notes']) == 0 for item in items), show({ 'error': 'note present', 'exported': exported })
  except json.JSONDecodeError:
    assert title.lower() in found.lower(), show({ 'error': 'JSON decode error', 'found': found })
    assert 'This is the child note' not in found, found

@when(u'I {change} the citation key')
def step_impl(context, change):
  assert change in ['pin', 'clear', 'force-refresh', 'refresh'], change
  assert len(context.selected) == 1
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.pinCiteKey(itemID, action)', itemID=context.selected[0], action=change)

@step(u'I {change} all citation keys')
def step_impl(context, change):
  assert change in ['pin', 'unpin', 'force-refresh', 'refresh'], change
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.pinCiteKey(null, action)', action=change)

@when(u'I set the title to "{title}"')
def step_impl(context, title):
  assert len(context.selected) == 1, context.selected
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.pinCiteKey(id, "set", citekey)', id=context.selected[0], citekey=citekey)

@when(u'I set the citation key to "{citekey}"')
def step_impl(context, citekey):
  assert len(context.selected) == 1, context.selected
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.pinCiteKey(id, "set", citekey)', id=context.selected[0], citekey=citekey)

@step(u'dump the cache to {cache}')
def step_impl(context, cache):
  cache = os.path.join(os.getcwd(), json.loads(cache))
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.dumpCache(filename)', filename=cache)

@then(u'"{found}" should match "{expected}"')
def step_impl(context, expected, found):
  expected = expand_scenario_variables(context, expected)
  if expected.startswith('~/'):
    expected = os.path.join(context.tmpDir, expected[2:])

  if found.startswith('~/'):
    found = os.path.join(context.tmpDir, found[2:])
  else:
    found = os.path.join(ROOT, 'test/fixtures', found)
  with open(found) as f:
    found = f.read()

  context.zotero.comparelib(expected=expected, found = found)

@step(u'I wait {seconds:d} seconds')
def step_impl(context, seconds):
  time.sleep(seconds)

@step(u'I wait until Zotero is idle')
def step_impl(context):
  while not context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.isIdle()'):
    time.sleep(5)

@step(u'I wait until migrations are done')
def step_impl(context):
  needsUpdate = '''
    var needsUpdate = await Zotero.DB.valueQueryAsync(
      "SELECT COUNT(*) FROM settings WHERE setting='globalSchema' AND key='migrateExtra'"
    );
    return needsUpdate
  '''

  start = time.perf_counter()
  while context.zotero.execute(needsUpdate):
    time.sleep(5)
    elapsed = time.perf_counter() - start
    if elapsed > 7:
      utils.print(datetime.timedelta(seconds=int(elapsed)))

@then(u'I should have {n} auto-exports registered')
def step_impl(context, n):
  n = int(n)
  registered = context.zotero.execute('return Zotero.BetterBibTeX.AutoExport.all().length')
  assert n == registered, f'expected {n}, found {registered}'

@step(u'I wait at most {seconds:d} seconds until all auto-exports are done')
def step_impl(context, seconds):
  printed = False
  timeout = True
  for n in range(seconds):
    if not context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.autoExportRunning()'):
      timeout = False
      break
    time.sleep(1)
    utils.print('.', end='')
    printed = True
  if printed: utils.print('')
  assert (not timeout), 'Auto-export timed out'

@step(u'I remove "{path}"')
def step_impl(context, path):
  os.remove(path)

@step(u'I reset the cache')
def step_impl(context):
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.resetCache()')

@step(u'I copy date-added/date-modified for the selected items from the extra field')
def step_impl(context):
  context.zotero.execute('await Zotero.BetterBibTeX.MenuHelper.patchDates()')

@step(u'I migrate TeX to extra for the selected items')
def step_impl(context):
  assert context.selected, 'No items selected for TeX migration'
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.migrateTeX()')

@step('I change {param} to {value} on the auto-export')
def step_impl(context, param, value):
  value = json.loads(value)
  context.zotero.execute('await Zotero.BetterBibTeX.TestSupport.editAutoExport(field, value)', field=param, value=value)

@step('I {action} its {field} field to {value}')
def step_impl(context, action, field, value):
  assert action in ['change', 'reset'], action
  assert len(context.selected) == 1, context.selected
  context.zotero.execute('''
    let items = await Zotero.Items.getAsync([id])
    let item = items[0]
    await item.loadAllData()
    item.setField(field, value)
    await item.saveTx()

    if (action === 'reset' && value === '') return

    items = await Zotero.Items.getAsync([id])
    item = items[0]
    if (item.getField(field) !== value) throw new Error(`expected ${JSON.stringify(value)}, got ${JSON.stringify(item.getField(field))}`)
  ''', id=context.selected[0], action=action, field=json.loads(field), value=json.loads(value))

@step('I {action} extension {xpi}')
def step_impl(context, action, xpi):
  if action == 'install':
    xpis = glob.glob(xpi)
    assert len(xpis) > 0, f'{xpi} not found'
    assert len(xpis) == 1, f'multiple candidates for {xpi}'
    context.zotero.execute('await Zotero.DebugBridge.install(xpi)', xpi=os.path.abspath(xpis[0]))
  elif action in ['enable', 'disable']:
    with rdp.RDPConnection() as zotero:
      zotero.execute("""
        const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs')
        const addon = await AddonManager.getAddonByID(addonID)
        const lifecycle = action === 'disable' ? 'shutdown' : 'startup'
        const completed = new Promise(resolve => {
          const observer = {
            [lifecycle]({ id }) {
              if (id !== addonID) return
              Zotero.Plugins.removeObserver(observer)
              resolve()
            },
          }
          Zotero.Plugins.addObserver(observer)
        })
        await addon[action]()
        await completed
      """, action=action, addonID=xpi)
  else:
    raise ValueError(f'Unsupported extension action {action}')

#@step('save a screenshot to {file}')
#def step_impl(context, file):
#  if platform.system() == 'Linux':
#    import autopy
#    autopy.bitmap.capture_screen().save(file)

@step('I benchmark the following exports')
def step_impl(context):
  tests = []
  for row in context.table:
    translator, cached = row
    tests.append({ 'translator': translator, 'cached': None if cached == '' else cached in [ 'true', 'yes' ] })
  table = context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.benchmark(tests)', tests=tests)
  headers = table[0].keys()
  rows = [ [ row[h] for h in headers ] for row in table ]
  column_styles = [ pytablewriter.style.Style(align='left') for h in headers ]
  writer = pytablewriter.MarkdownTableWriter(headers=headers, value_matrix=rows, column_styles=column_styles, margin=1)
  utils.print('\n' + writer.dumps())

@then(u'the citation key should be "{expected}"')
def step_impl(context, expected):
  assert type(context.selected) == list and len(context.selected) == 1, context.selected
  found = context.zotero.execute('return await Zotero.BetterBibTeX.TestSupport.citationKey(itemID)', itemID=context.selected[0])
  assert found == expected, { 'expected': expected, 'found': found }

@then(u'a pull-export from "{collection}" with "{preferences}" should match "{expected}"')
def step_impl(context, collection, preferences, expected):
  preferences = expand_scenario_variables(context, preferences)
  expected = expand_scenario_variables(context, expected)
  url = context.zotero.pull_export_url(collection)

  with open(os.path.join(utils.FIXTURES, expected)) as f:
    _expected = f.read()

  with open(os.path.join(utils.FIXTURES, preferences)) as f:
    _preferences = f.read().encode('utf-8')

  req = urllib.request.Request(url, data=_preferences, method='POST')
  req.add_header('Content-Type', 'application/json')
  with urllib.request.urlopen(req) as response:
    _found = response.read().decode('utf-8')

  try:
    assert_equal_diff(_expected, _found)
  except Exception as e:
    utils.exported(expected, _found)
    raise

@step(u'I change the name of the {nth} author to [{name}]')
def step_impl(context, nth, name):
  nth = int(re.sub('[a-z]+', '', numerize(nth))) - 1
  if '][' in name:
    name = name.split('][')
    name = { 'lastName': name[0], 'firstName': name[1] }
  else:
    name = { 'name': name }
  context.zotero.execute('''
    const item = await Zotero.Items.get(itemID)
    const { creatorType, creatorTypeID, fieldMode } = item.getCreator(nth)
    item.setCreator(nth, { creatorType, creatorTypeID, fieldMode, ...name })
    await item.saveTx()
  ''', nth=nth, itemID=context.selected[0], name=name)



@when(u'I call JSON-RPC method "{method}" with params {params}')
def step_impl(context, method, params):
  response = requests.post(
    'http://127.0.0.1:23119/better-bibtex/json-rpc',
    json={'jsonrpc': '2.0', 'method': method, 'params': json.loads(params), 'id': 1},
    headers={'Content-Type': 'application/json'},
  )
  context.jsonrpc_response = response.json()

@then(u'the JSON-RPC response should have no error')
def step_impl(context):
  assert 'error' not in context.jsonrpc_response, f'Unexpected error: {context.jsonrpc_response.get("error")}'

@then(u'the JSON-RPC result for "{citekey}" should be null')
def step_impl(context, citekey):
  result = context.jsonrpc_response.get('result', {})
  assert result.get(citekey) is None, f'Expected null for {citekey}; got {result.get(citekey)!r}'

@then(u'the JSON-RPC result for "{citekey}" should be "{expected}"')
def step_impl(context, citekey, expected):
  result = context.jsonrpc_response.get('result', {})
  assert result.get(citekey) == expected, f'Expected {expected!r} for {citekey}; got {result.get(citekey)!r}'

@then('the disabled monkey-patches work')
def step_impl(context):
  with rdp.RDPConnection() as zotero:
    serialized = zotero.execute('return Zotero.getActiveZoteroPane().getSelectedItems().map(item => Zotero.Utilities.Internal.itemToExportFormat(item))')
    assert type(serialized) == list, f'Expected serialized object, got {type(serialized)}, {json.dumps(serialized)}'

@step('I clear the performance profiles')
def step_impl(context):
  profiles = Path('~/.BBTTEST/zotero/better-bibtex/profiling').expanduser()
  for p in profiles.iterdir():
    if p.is_file():
      p.unlink()

@step('I create a performance profile snapshot')
def step_impl(context):
  with rdp.RDPConnection() as zotero:
    zotero.execute("await Zotero.BetterBibTeX.TestSupport.profilerSnapshot('snapshot')")
