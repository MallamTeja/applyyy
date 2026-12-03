// Define the interface for the generated interview prep pack.
// WHY: We need a typed structure for the database insertion and UI consumption.
export interface InterviewPrepPack {
  // A brief overview of the company.
  // WHY: Helps the candidate understand who they are interviewing with.
  companyResearchOverview: string;
  // A list of questions tailored to the role.
  // WHY: Allows the candidate to practice answering relevant questions.
  roleSpecificQuestions: string[];
  // A list of experience highlights to emphasize.
  // WHY: Reminds the candidate what parts of their background fit the job best.
  experienceHighlights: string[];
  // A list of general talking points or questions for the interviewer.
  // WHY: Ensures the candidate has things to say or ask during the interview.
  talkingPoints: string[];
}
