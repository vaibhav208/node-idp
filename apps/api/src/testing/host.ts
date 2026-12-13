import type { RepositoryHost } from '@idp/domain';

const unused = () => Promise.reject(new Error('unused in this test'));

/** The RepositoryHost methods a test that doesn't touch variables or secrets can ignore. */
export const configHostStubs: Pick<
  RepositoryHost,
  | 'listVariables'
  | 'listSecretNames'
  | 'setSecrets'
  | 'deleteVariable'
  | 'deleteSecret'
  | 'deleteRepository'
  | 'downloadArchive'
  | 'listRuns'
> = {
  listVariables: unused,
  listSecretNames: unused,
  setSecrets: unused,
  deleteVariable: unused,
  deleteSecret: unused,
  deleteRepository: unused,
  downloadArchive: unused,
  listRuns: unused,
};
