# vpc.tf - Réseau virtuel NIVARD sur AWS

# VPC principal - notre réseau privé
resource "aws_vpc" "nivard" {
  cidr_block           = "10.0.0.0/16"
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = {
    Name    = "nivard-vpc"
    Project = "nivard-btp"
  }
}

# Sous-réseau public (pour le backend EC2)
resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.nivard.id
  cidr_block              = "10.0.1.0/24"
  availability_zone       = "eu-west-3a"
  map_public_ip_on_launch = true

  tags = {
    Name = "nivard-public"
  }
}

# Sous-réseau privé (pour la base de données RDS)
resource "aws_subnet" "private" {
  vpc_id            = aws_vpc.nivard.id
  cidr_block        = "10.0.2.0/24"
  availability_zone = "eu-west-3b"

  tags = {
    Name = "nivard-private"
  }
}

# Internet Gateway - permet au VPC d'accéder à internet
resource "aws_internet_gateway" "nivard" {
  vpc_id = aws_vpc.nivard.id

  tags = {
    Name = "nivard-igw"
  }
}

# Table de routage - dirige le trafic vers internet
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.nivard.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.nivard.id
  }

  tags = {
    Name = "nivard-public-rt"
  }
}

# Association subnet public avec la table de routage
resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}