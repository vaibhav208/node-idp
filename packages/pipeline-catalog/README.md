# @idp/pipeline-catalog

Loads and validates `pipeline-modules/*/module.yaml` into a catalogue.

`loadCatalog(dir)` reads and validates every `module.yaml` (strict schema, id = folder name, `requires` known and not in a later stage, no cycles); errors list every problem and never echo values. Stages run in order: setup, install, quality, build, package.
