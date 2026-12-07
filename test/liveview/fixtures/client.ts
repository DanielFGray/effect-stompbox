/** An app's browser entry: the default client, with the app's mounts. */
import { start } from '../../../src/liveview/client/index.ts'
import { mounts } from './title.ts'

start({ mounts })
