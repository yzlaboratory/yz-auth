import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm'

const name = process.argv[2]

if (!name) {
  console.error('usage: print-parameter <name>')
  process.exit(2)
}

const client = new SSMClient()
const result = await client.send(
  new GetParameterCommand({
    Name: name,
    WithDecryption: true,
  }),
)

if (result.Parameter?.Value === undefined) {
  console.error(`parameter not found: ${name}`)
  process.exit(1)
}

process.stdout.write(result.Parameter.Value)
