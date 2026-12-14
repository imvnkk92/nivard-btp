#!/bin/bash
set -euo pipefail
REGION=eu-west-3
BUCKET="nivard-btp-backups-$(aws sts get-caller-identity --query Account --output text)"
FILE="nivard-$(date +%F-%H%M).sql.gz"

docker exec ec2-user-postgres-1 pg_dump -U nivard -d nivard | gzip > /tmp/$FILE
aws s3 cp /tmp/$FILE s3://$BUCKET/db/$FILE --region $REGION
rm /tmp/$FILE
echo "Sauvegarde OK : $FILE"