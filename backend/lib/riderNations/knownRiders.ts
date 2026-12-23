// #8746: fulde navne på kendte ryttere (nuværende og tidligere), som listerne ellers kunne ramme.
// En opdigtet rytter må ikke hedde det samme som en rigtig stjerne. Listen tjekkes uden accenter,
// så stavemåden er ligegyldig. Efternavne, der peger på én bestemt rytter (Pogačar, Evenepoel, Froome),
// står slet ikke i navnelisterne.

import { foldNameNordic } from "../pcmRiderMatcher.js";

const KNOWN = `
  Mads Pedersen, Kasper Pedersen, Casper Pedersen, Magnus Nielsen, Frederik Madsen, Tobias Lund, Anders Lund,
  Rasmus Bøgh, Jonas Rasmussen, Jonas Hansen, Magnus Bak, Jakob Egholm, Alexander Rasmussen, Mathias Jensen,
  Tobias Johannessen, Anders Johannessen, Fredrik Hagen, Kasper Haugland, Gustav Larsson, Lucas Eriksson,
  Jakob Eriksson, Erik Pettersson, Emīls Liepiņš, Rokas Adomaitis, Tomas Vaitkus,
  Julien Bernard, Romain Grégoire, Guillaume Martin, Maxime Chevalier, Jérémy Roy, Simon Pellaud, Pascal Simon,
  Kobe Goossens, Stan Dewulf, Toon Aerts, Stijn Vandenberghe, Jelle Van Damme, Jasper De Plus, Tim Willems,
  Marijn van den Berg, Lars van den Berg, Julius van den Berg, Jan Janssen,
  Jonas Koch, Julian Kern, Paul Martens, Stefan Schumacher, Georg Zimmermann, Daniel Auer, Joel Suter, Jan Christen,
  Fabio Christen, Urs Zimmermann, Mauro Schmid,
  Ben Turner, James Shaw, Samuel Watson, Tom Simpson, Daniel Lloyd, Matthew Holmes, Jacob Scott, George Bennett,
  Sean Kelly, Sean Quinn, Darragh O'Mahony, Lucas Hamilton, Liam Walsh, Hamish McKenzie, Reuben Thompson,
  Campbell Stewart, George Jackson, Simon Clarke, Cameron Scott, Stephen Williams, Matthew Greenwood,
  Davide Martinelli, Francesco Romano, Alessio Martinelli, Giacomo Villa, Filippo Colombo, Luca Paolini,
  Carlos Rodríguez, Óscar Rodríguez, Samuel Sánchez, David González, Javier Moreno, Jesús Hernández, Daniel Navarro,
  Daniel Moreno, Rubén Fernández, Gonzalo Serrano, Miguel Ángel López, Pablo Torres, José Luis Rodríguez,
  Luis Herrera, Asier Etxeberria, Unai Etxeberria, Cristian Rodríguez, Mikel Zabala,
  João Almeida, João Pedro Almeida, Rui Costa, Rui Oliveira, Ivo Oliveira, José Azevedo, Tiago Machado, Bruno Pires,
  André Cardoso, José Gonçalves, José Mendes, Rafael Reis, António Carvalho, João Rodrigues, Daniel Freitas,
  Filipe Cardoso, Fábio Costa, Hugo Nunes, Tiago Antunes, Luís Fernandes, Nuno Ribeiro, Francisco Campos, Pedro Silva,
  Lucas Lopes, Gonçalo Tavares, Tiago Ferreira, Diogo Gonçalves,
  Jakub Kaczmarek, Josef Černý, Tomáš Kopecký, Michal Kolář, Lukáš Kubiš, Domen Novak, Kristjan Koren, Kristijan Koren,
  Rok Korošec, Žiga Jerman, Kristjan Hočevar, Karlo Jurišić, Ognjen Ilić, Nikolay Mihaylov, Stefan Hristov,
  Daniel Petrov, Cristian Railean, Serhii Honchar, Matvey Nikitin,
  Sang-hoon Park, Gang Xu, Haoyu Su, Akmal Zakaria, Nur Aiman Rosli, Rustom Lim, Joshua Pascual, Arvind Panwar,
  Dinesh Kumar, Dilawar Singh, Ahmed Al Mansoori, Saif Al Kaabi, Mohammed Al Mansoori, Jaber Al Mansoori,
  Abdulla Al Ali,
  Abderrahmane Mansouri, Islam Mansouri, Hamza Mansouri, Biniam Ghirmay, Awet Ghebremedhin, Nahom Zeray,
  Robel Tewelde, Petros Mengis, Moise Mugisha, Samuel Mugisha, Eric Manizabayo, Didier Munyaneza,
  Jean Bosco Nsengimana, Emmanuel Iradukunda, Eric Habimana, Samuel Niyonkuru, Étienne Tuyizere, David Matovu,
  Geoffrey Langat, Samuel Mwangi, Jaco Venter, Johan van Zyl, Morné van Niekerk, Hendrik Kruger, Harouna Ilboudo,
  Rasmané Ouédraogo, Abdoul Nikiéma, Souleymane Koné, Abou Sanogo, Dário António, Walter Silva,
  Tyler Hamilton, Tyler Williams, Benjamin King, Carter Jones, Nathan Brown, Benjamin Perry,
  Ulises Castillo, Daniel Martínez, Cristian Muñoz, Víctor Hugo Peña, Álvaro Mejía, Brandon Rivera, Juan Pablo Suárez,
  Juan Pablo Valencia, Germán Gómez, Nicolás Gómez, Jhojan García, Alejandro Osorio, Julián Cardona,
  Santiago Montenegro, Jorge Montenegro, Byron Guamán, Yurgen Ramírez, Jackson Rodríguez, Vicente Rojas,
  Guillermo Silva, Bryan Villalobos, Gabriel Rojas, Esdras Morales, Carlos Samudio, Ismael Sánchez
`;

/** Navnene foldet med foldNameNordic, som alle andre navnetjek i spillet. */
export const KNOWN_RIDER_NAMES: ReadonlySet<string> = new Set(
  KNOWN.split(",").map((name) => foldNameNordic(name.trim())).filter(Boolean),
);
