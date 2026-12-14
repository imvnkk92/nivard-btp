\# NIVARD BTP Gestion



Logiciel de gestion BTP (devis, chantiers, facturation, appels d'offres) développé et déployé sur AWS.



\## Infrastructure AWS



\- \*\*EC2\*\* (t3.micro, Amazon Linux 2023) — serveur d'application

\- \*\*ECR\*\* — registre Docker privé pour les images

\- \*\*IAM\*\* — rôle attaché à l'EC2 pour accéder à ECR sans credentials en dur

\- \*\*VPC + Security Groups\*\* — réseau isolé, ports exposés contrôlés

\- \*\*Terraform\*\* — infrastructure provisionnée en IaC



\## CI/CD



Pipeline GitHub Actions déclenchée à chaque `git push` sur `main` :

1\. Build de l'image Docker

2\. Push vers ECR

3\. Déploiement SSH sur EC2 via docker-compose



Secrets gérés via GitHub Secrets (jamais de credentials dans le code).



\## Stack applicative



Node.js 22 · TypeScript · Fastify · React + Vite · PostgreSQL 16



\## Lancer en local



```bash

npm install

cp .env.example .env

npm run migrate

npm run dev

```



\## Terraform



```bash

cd terraform

terraform init

terraform apply

```

## Sauvegardes PostgreSQL

Le script `scripts/backup-db.sh` exporte la base vers un bucket S3 chiffré (conservation 30 jours).
Installation sur le serveur : copier le script, `chmod +x`, puis planifier avec cron :
`0 3 * * * /home/ec2-user/backup-db.sh >> /home/ec2-user/backup.log 2>&1`
Aucun mot de passe dans le script : accès à S3 par le rôle IAM de l'instance.

